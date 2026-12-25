use sakuban_core::parse_heading_line;
use sakuban_core::text::{is_blank, is_space, trim, trim_end};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SectionDraft {
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpenedSection {
    pub level: u8,
    pub gap: usize,
    pub draft: SectionDraft,
}

fn body_text(body: &str) -> &str {
    let mut rest = body;
    while let Some((line, after)) = rest.split_once('\n') {
        if !line.strip_suffix('\r').unwrap_or(line).chars().all(|letter| matches!(letter, ' ' | '\t')) {
            break;
        }
        rest = after;
    }
    trim_end(rest)
}

pub fn open_section(source: &str) -> OpenedSection {
    let mut lines = source.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line));
    let first = lines.next().unwrap_or_default();
    let rest: Vec<&str> = lines.collect();
    let heading = parse_heading_line(first);
    let gap = rest.iter().take_while(|line| is_blank(line)).count();
    let body = rest[gap..].join("\n");
    OpenedSection {
        level: heading.as_ref().map_or(1, |heading| heading.level),
        gap: if body.is_empty() { 1 } else { gap },
        draft: SectionDraft { title: heading.map_or_else(|| trim(first).into(), |heading| heading.title), body },
    }
}

pub fn title_text(title: &str) -> String {
    let mut plain = String::with_capacity(title.len());
    let mut rest = title;
    while let Some((before, comment)) = rest.split_once("<!--") {
        plain.push_str(before);
        plain.push(' ');
        rest = comment.split_once("-->").map_or("", |(_, after)| after);
    }
    plain.push_str(rest);
    plain.split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

pub fn draft_source(opened: &OpenedSection, draft: &SectionDraft) -> String {
    let head = format!("{} {}", "#".repeat(opened.level.into()), title_text(&draft.title));
    match body_text(&draft.body) {
        "" => head,
        body => format!("{head}\n{}{body}", "\n".repeat(opened.gap)),
    }
}

pub fn first_chapter_source(draft: &SectionDraft) -> String {
    let title = title_text(&draft.title);
    match body_text(&draft.body) {
        "" => format!("# {title}\n"),
        body => format!("# {title}\n\n{body}\n"),
    }
}
