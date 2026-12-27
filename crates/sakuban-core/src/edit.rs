use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

use crate::parse::{
    code_spans, fenced_lines, format_heading_line, format_marker, parse_chapter, parse_heading_line, parse_marker, slugify, unique_id, wiki_links,
};
use crate::text::{is_blank, trim, trim_end};
use crate::types::*;

pub const NEW_SECTION_TITLE: &str = "New section";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HeadingDepthError;

impl std::fmt::Display for HeadingDepthError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Markdown supports six heading levels. Add a sibling instead.")
    }
}

impl std::error::Error for HeadingDepthError {}

#[derive(Clone, Copy, Debug, Default)]
pub enum InsertAt<'a> {
    #[default]
    End,
    Before(&'a Section),
    After(&'a Section),
    ChildOf(&'a Section),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inserted {
    pub content: String,
    pub heading_line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveDirection {
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Placement {
    Before,
    After,
    Child,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    SamePlace,
    IntoItself,
    TooDeep,
    Unsafe,
}

impl Refusal {
    pub const fn text(self) -> &'static str {
        match self {
            Self::SamePlace => "The section is already there.",
            Self::IntoItself => "A section cannot go inside itself.",
            Self::TooDeep => "That would put a heading below level 6, the deepest Markdown has.",
            Self::Unsafe => "That move would have changed other sections, so it was not made.",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelocationPlan {
    pub level: u8,
    pub delta: i8,
    pub parent_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Relocation {
    pub plan: RelocationPlan,
    pub content: String,
    pub heading_line: usize,
}

fn line_starts(content: &str) -> Vec<usize> {
    let first = if content.starts_with('\u{feff}') { '\u{feff}'.len_utf8() } else { 0 };
    let after_breaks = content.match_indices('\n').map(|(at, _)| at + 1);
    [first].into_iter().chain(after_breaks).chain([content.len()]).collect()
}

fn spliced(content: &str, range: Range<usize>, replacement: &str) -> String {
    [&content[..range.start], replacement, &content[range.end..]].concat()
}

fn breaks_in(text: &str) -> usize {
    text.bytes().filter(|byte| *byte == b'\n').count()
}

fn starts_with_break(text: &str) -> bool {
    text.starts_with('\n') || text.starts_with("\r\n")
}

fn without_last_break(text: &str) -> Option<&str> {
    text.strip_suffix('\n').map(|rest| rest.strip_suffix('\r').unwrap_or(rest))
}

fn without_last_breaks(text: &str) -> &str {
    std::iter::successors(Some(text), |text| without_last_break(text)).last().unwrap_or(text)
}

fn ends_with_blank_line(text: &str) -> bool {
    without_last_break(text).is_some_and(|rest| rest.ends_with('\n'))
}

fn last_content_line(chapter: &Chapter, section: &Section) -> usize {
    let body = &chapter.lines[section.heading_line + 1..section.own_end_line];
    section.heading_line + body.iter().rposition(|line| !is_blank(line)).map_or(0, |last| last + 1)
}

fn subtree<'a>(chapter: &'a Chapter, section: &Section) -> &'a [Section] {
    let position = |line: usize| chapter.sections.partition_point(|other| other.heading_line < line);
    &chapter.sections[position(section.heading_line)..position(section.subtree_end_line)]
}

fn strip_marker(line: &str) -> Cow<'_, str> {
    let Some((_, range)) = parse_marker(line) else { return Cow::Borrowed(line) };
    let mut plain = [trim_end(&line[..range.start]), &line[range.end..]].concat();
    plain.truncate(trim_end(&plain).len());
    Cow::Owned(plain)
}

fn with_marker(line: &str, marker: &SectionMarker) -> String {
    format!("{} {}", strip_marker(line), format_marker(marker))
}

fn new_marker(id: &str, status: Option<SectionStatus>) -> SectionMarker {
    SectionMarker { prefix: "section".to_owned(), id: id.to_owned(), status, extra: Vec::new() }
}

fn marker_after_title_edit(chapter: &Chapter, section: &Section, title: &str) -> Option<SectionMarker> {
    if section.marker.is_some() || section.title == title {
        return section.marker.clone();
    }
    if section.title != NEW_SECTION_TITLE {
        return Some(new_marker(&section.id, None));
    }
    let base = slugify(title);
    let mut taken: HashSet<String> = chapter.sections.iter().map(|other| &other.id).filter(|id| **id != section.id).cloned().collect();
    taken.contains(&base).then(|| new_marker(&unique_id(&base, &mut taken), None))
}

fn source_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text.split('\n').collect();
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        *line = line.strip_suffix('\r').unwrap_or(line);
    }
    let end = lines.iter().rposition(|line| !is_blank(line)).map_or(0, |last| last + 1);
    let start = lines[..end].iter().position(|line| !is_blank(line)).unwrap_or(end);
    lines[start..end].to_vec()
}

fn lead_of(head: &str, eol: &str) -> String {
    if head.is_empty() {
        return String::new();
    }
    let missing = if head.ends_with('\n') { "" } else { eol };
    let crowded = !is_blank(head) && !ends_with_blank_line(&[head, missing].concat());
    [missing, if crowded { eol } else { "" }].concat()
}

fn tail_of(rest: &str, eol: &str) -> String {
    eol.repeat(if rest.is_empty() || starts_with_break(rest) { 1 } else { 2 })
}

pub fn section_source(chapter: &Chapter, section: &Section) -> String {
    let mut source = strip_marker(&chapter.lines[section.heading_line]).into_owned();
    for line in &chapter.lines[section.heading_line + 1..=last_content_line(chapter, section)] {
        source.push('\n');
        source.push_str(line);
    }
    source
}

pub fn replace_section_source(chapter: &Chapter, section: &Section, new_source: &str) -> String {
    let starts = line_starts(&chapter.content);
    let start = starts[section.heading_line];
    let mut lines = source_lines(new_source);
    let Some(first) = lines.first().copied() else {
        return spliced(&chapter.content, start..starts[section.own_end_line], "");
    };
    if lines.join("\n") == section_source(chapter, section) {
        return chapter.content.to_string();
    }

    let typed = parse_heading_line(first).filter(|heading| heading.marker.is_none());
    let marker = typed.and_then(|heading| marker_after_title_edit(chapter, section, &heading.title));
    let marked = marker.map(|marker| with_marker(first, &marker));
    if let Some(marked) = &marked {
        lines[0] = marked;
    }
    let last = last_content_line(chapter, section);
    spliced(&chapter.content, start..starts[last] + chapter.lines[last].len(), &lines.join(chapter.eol.as_str()))
}

fn rewrite_marker(chapter: &Chapter, section: &Section, marker: &SectionMarker) -> String {
    let line = &chapter.lines[section.heading_line];
    let start = line_starts(&chapter.content)[section.heading_line];
    spliced(&chapter.content, start..start + line.len(), &with_marker(line, marker))
}

pub fn set_section_status(chapter: &Chapter, section: &Section, status: Option<SectionStatus>) -> String {
    if section.status == status || (section.marker.is_none() && status.is_none()) {
        return chapter.content.to_string();
    }
    let marker = match section.marker.clone() {
        Some(mut marker) => {
            marker.status = status;
            marker.extra.retain(|(name, _)| status.is_none() || name != "status");
            marker
        }
        None => new_marker(&section.id, status),
    };
    rewrite_marker(chapter, section, &marker)
}

pub fn ensure_section_marker(chapter: &Chapter, section: &Section) -> String {
    match section.marker {
        Some(_) => chapter.content.to_string(),
        None => rewrite_marker(chapter, section, &new_marker(&section.id, None)),
    }
}

pub fn insert_section(chapter: &Chapter, at: InsertAt<'_>, title: &str, level: u8) -> Result<Inserted, HeadingDepthError> {
    let (line, level) = match at {
        InsertAt::End => (chapter.lines.len(), level.clamp(1, 6)),
        InsertAt::Before(section) => (section.heading_line, section.level),
        InsertAt::After(section) => (section.subtree_end_line, section.level),
        InsertAt::ChildOf(parent) if parent.level >= 6 => return Err(HeadingDepthError),
        InsertAt::ChildOf(parent) => (parent.subtree_end_line, parent.level + 1),
    };
    let eol = chapter.eol.as_str();
    let (head, rest) = chapter.content.split_at(line_starts(&chapter.content)[line]);
    let lead = lead_of(head, eol);
    let content = [head, &lead, &format_heading_line(level, title, None), &tail_of(rest, eol), rest].concat();
    Ok(Inserted { heading_line: breaks_in(head) + breaks_in(&lead), content })
}

pub fn delete_section(chapter: &Chapter, section: &Section) -> String {
    let starts = line_starts(&chapter.content);
    spliced(&chapter.content, starts[section.heading_line]..starts[section.subtree_end_line], "")
}

pub fn move_section(chapter: &Chapter, section: &Section, direction: MoveDirection) -> Option<String> {
    let siblings: Vec<&Section> = chapter.sections.iter().filter(|other| other.parent_id == section.parent_id).collect();
    let index = siblings.iter().position(|other| other.heading_line == section.heading_line)?;
    let first = match direction {
        MoveDirection::Up => index.checked_sub(1)?,
        MoveDirection::Down => index,
    };
    let (first, second) = (siblings[first], *siblings.get(first + 1)?);

    let starts = line_starts(&chapter.content);
    let (a_start, b_start, b_end) = (starts[first.heading_line], starts[second.heading_line], starts[second.subtree_end_line]);
    let eol = chapter.eol.as_str();
    let mut swapped = chapter.content[b_start..b_end].to_owned();
    if !swapped.ends_with('\n') {
        swapped.push_str(eol);
    }
    if !ends_with_blank_line(&swapped) {
        swapped.push_str(eol);
    }
    let a = &chapter.content[a_start..b_start];
    if b_end == chapter.content.len() {
        swapped.push_str(without_last_breaks(a));
        swapped.push_str(if chapter.content.ends_with('\n') { eol } else { "" });
    } else {
        swapped.push_str(a);
    }
    Some(spliced(&chapter.content, a_start..b_end, &swapped))
}

fn shifted_level(level: u8, delta: i8) -> Option<u8> {
    level.checked_add_signed(delta).filter(|level| (1..=6).contains(level))
}

pub fn shift_section_level(chapter: &Chapter, section: &Section, delta: i8) -> Option<String> {
    let starts = line_starts(&chapter.content);
    let mut content = String::with_capacity(chapter.content.len() + chapter.sections.len());
    let mut copied = 0;
    for shifted in subtree(chapter, section) {
        let line = &chapter.lines[shifted.heading_line];
        let marks = starts[shifted.heading_line] + line.len() - line.trim_start_matches(' ').len();
        content.push_str(&chapter.content[copied..marks]);
        content.extend(std::iter::repeat_n('#', usize::from(shifted_level(shifted.level, delta)?)));
        copied = marks + usize::from(shifted.level);
    }
    content.push_str(&chapter.content[copied..]);
    Some(content)
}

const fn insertion_line(target: &Section, placement: Placement) -> usize {
    match placement {
        Placement::Before => target.heading_line,
        Placement::After | Placement::Child => target.subtree_end_line,
    }
}

const fn line_without(section: &Section, line: usize) -> usize {
    if line >= section.subtree_end_line { line - (section.subtree_end_line - section.heading_line) } else { line }
}

pub fn relocation_plan(chapter: &Chapter, section: &Section, target: &Section, placement: Placement) -> Result<RelocationPlan, Refusal> {
    if (section.heading_line..section.subtree_end_line).contains(&target.heading_line) {
        let in_place = target.heading_line == section.heading_line && placement != Placement::Child;
        return Err(if in_place { Refusal::SamePlace } else { Refusal::IntoItself });
    }
    let (level, parent_id) = match placement {
        Placement::Child => (target.level + 1, Some(target.id.clone())),
        Placement::Before | Placement::After => (target.level, target.parent_id.clone()),
    };
    let delta = level.cast_signed() - section.level.cast_signed();
    if subtree(chapter, section).iter().any(|moved| shifted_level(moved.level, delta).is_none()) {
        return Err(Refusal::TooDeep);
    }
    if delta == 0 && line_without(section, insertion_line(target, placement)) == section.heading_line {
        return Err(Refusal::SamePlace);
    }
    Ok(RelocationPlan { level, delta, parent_id })
}

pub fn relocate_section(chapter: &Chapter, section: &Section, target: &Section, placement: Placement) -> Result<Relocation, Refusal> {
    let plan = relocation_plan(chapter, section, target, placement)?;
    let eol = chapter.eol.as_str();
    let ends_with_break = chapter.content.ends_with('\n');
    let shifted = shift_section_level(chapter, section, plan.delta).ok_or(Refusal::TooDeep)?;
    let starts = line_starts(&shifted);
    let moved = starts[section.heading_line]..starts[section.subtree_end_line];
    let block = without_last_breaks(&shifted[moved.clone()]);

    let mut rest = spliced(&shifted, moved.clone(), "");
    if moved.end == shifted.len() {
        rest.truncate(without_last_breaks(&rest).len());
        if ends_with_break {
            rest.push_str(eol);
        }
    }
    let rest_starts = line_starts(&rest);
    let line = line_without(section, insertion_line(target, placement));
    let (head, tail) = rest.split_at(rest_starts[line.min(rest_starts.len() - 1)]);
    let lead = lead_of(head, eol);
    let after = if tail.is_empty() && !ends_with_break { String::new() } else { tail_of(tail, eol) };

    let relocation = Relocation { plan, heading_line: breaks_in(head) + breaks_in(&lead), content: [head, &lead, block, &after, tail].concat() };
    landed_as_planned(chapter, section, &relocation).then_some(relocation).ok_or(Refusal::Unsafe)
}

struct Outline<'a> {
    chapter: &'a Chapter,
    title_by_id: HashMap<&'a str, &'a str>,
}

impl<'a> Outline<'a> {
    fn of(chapter: &'a Chapter) -> Self {
        Self { chapter, title_by_id: chapter.sections.iter().map(|section| (section.id.as_str(), section.title.as_str())).collect() }
    }

    fn title(&self, id: Option<&String>) -> Option<&'a str> {
        self.title_by_id.get(id?.as_str()).copied()
    }

    fn outside(&self, block: &Section) -> Vec<(&'a str, Option<&'a str>, u8)> {
        let is_outside = |section: &&Section| !(block.heading_line..block.subtree_end_line).contains(&section.heading_line);
        let sections = self.chapter.sections.iter().filter(is_outside);
        let mut shapes: Vec<_> = sections.map(|section| (section.title.as_str(), self.title(section.parent_id.as_ref()), section.level)).collect();
        shapes.sort_unstable();
        shapes
    }
}

fn reparsed(chapter: &Chapter, content: &str) -> Chapter {
    parse_chapter(&chapter.path, Arc::from(content), Some(String::new()))
}

fn landed_as_planned(chapter: &Chapter, section: &Section, relocation: &Relocation) -> bool {
    let Relocation { plan, content, heading_line } = relocation;
    let after = reparsed(chapter, content);
    let Some(moved) = after.sections.iter().find(|other| other.heading_line == *heading_line) else { return false };
    let (was, is) = (Outline::of(chapter), Outline::of(&after));
    let (carried, wanted) = (subtree(&after, moved), subtree(chapter, section));
    let same_shape = |(now, before): (&Section, &Section)| now.title == before.title && Some(now.level) == shifted_level(before.level, plan.delta);
    after.sections.len() == chapter.sections.len()
        && is.title(moved.parent_id.as_ref()) == was.title(plan.parent_id.as_ref())
        && carried.len() == wanted.len()
        && carried.iter().zip(wanted).all(same_shape)
        && is.outside(moved) == was.outside(section)
}

pub fn keeps_its_sections(before: &Chapter, content: &str) -> bool {
    let titles = |chapter: &Chapter| {
        let mut titles: Vec<String> = chapter.sections.iter().map(|section| section.title.clone()).collect();
        titles.sort_unstable();
        titles
    };
    titles(before) == titles(&reparsed(before, content))
}

pub fn new_chapter_content(title: &str) -> String {
    let title = trim(title);
    format!("# {}\n", if title.is_empty() { "Untitled" } else { title })
}

pub fn structural_damage(before: &Chapter, after: &Chapter, edited_id: &str) -> Vec<String> {
    let Some(index) = before.sections.iter().position(|section| section.id == edited_id) else { return Vec::new() };
    let edited = &before.sections[index];
    let is_placeholder = |section: &Section| !section.has_marker && section.title == NEW_SECTION_TITLE;
    let names_placeholder = is_placeholder(edited) && after.sections.get(index).is_none_or(|now| now.title != NEW_SECTION_TITLE);
    let is_same = |was: &Section, now: &Section| was.id == now.id && was.level == now.level;
    let is_renumbered = |was: &Section, now: &Section| {
        let lines_below = |chapter: &Chapter, section: &Section| chapter.lines.len() - section.heading_line;
        names_placeholder && is_placeholder(was) && is_placeholder(now) && was.level == now.level && lines_below(before, was) == lines_below(after, now)
    };

    let (earlier, following) = (&before.sections[..index], &before.sections[index + 1..]);
    let damaged_before = earlier.iter().enumerate().filter(|(at, was)| !after.sections.get(*at).is_some_and(|now| is_same(was, now)));
    let damaged_after = following.iter().rev().enumerate().filter(|(from_end, was)| {
        let now = after.sections.len().checked_sub(from_end + 1).map(|at| &after.sections[at]);
        !now.is_some_and(|now| is_same(was, now) || is_renumbered(was, now))
    });
    let mut damaged_after: Vec<&Section> = damaged_after.map(|(_, was)| was).collect();
    damaged_after.reverse();
    damaged_before.map(|(_, was)| was).chain(damaged_after).map(|section| section.title.clone()).collect()
}

pub fn insert_source(chapter: &Chapter, before: Option<&Section>, source: &str) -> String {
    let eol = chapter.eol.as_str();
    let line = before.map_or(chapter.lines.len(), |section| section.heading_line);
    let (head, rest) = chapter.content.split_at(line_starts(&chapter.content)[line]);
    let text = trim_end(source).replace("\r\n", "\n").replace('\n', eol);
    [head, &lead_of(head, eol), &text, &tail_of(rest, eol), rest].concat()
}

fn with_code_masked(line: &str) -> String {
    let mut masked = line.to_owned();
    for span in code_spans(line) {
        masked.replace_range(span.clone(), &"\0".repeat(span.len()));
    }
    masked
}

pub fn rewrite_link_chapters(content: &str, rename: &dyn Fn(&str) -> Option<String>) -> String {
    let lines: Vec<&str> = content.split('\n').collect();
    let mut rewritten = String::new();
    let mut copied = 0;
    let mut line_start = 0;
    for (line, skipped) in lines.iter().zip(fenced_lines(&lines, 0)) {
        if !skipped && line.contains("[[") {
            for link in wiki_links(&with_code_masked(line)).filter(|link| !is_blank(link.chapter)) {
                let Some(name) = rename(link.chapter).filter(|name| name != link.chapter) else { continue };
                let start = line_start + link.range.start + 2;
                rewritten.push_str(&content[copied..start]);
                rewritten.push_str(&name);
                copied = start + link.chapter.len();
            }
        }
        line_start += line.len() + 1;
    }
    rewritten.push_str(&content[copied..]);
    rewritten
}

pub fn shared(content: String) -> Arc<str> {
    Arc::from(content)
}
