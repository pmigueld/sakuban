use std::cell::OnceCell;
use std::collections::VecDeque;

use sakuban_core::RunUsage;

use super::event::{detail_of, plain_line};
use super::{AgentParser, ParsedEvent, ParsedFailure, ParserKind, Terminal, js};

const TAIL_LINES: usize = 200;

#[derive(Default)]
pub(super) struct TextParser {
    tail: VecDeque<String>,
    summary: OnceCell<Option<String>>,
}

fn without_colours(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(at) = rest.find("\u{1b}[") {
        out.push_str(&rest[..at]);
        let body = rest[at + 2..].trim_start_matches(|c: char| c.is_ascii_digit() || c == ';' || c == '?');
        let body = body.trim_start_matches(|c| (' '..='/').contains(&c));
        if body.starts_with(|c| ('@'..='~').contains(&c)) {
            rest = &body[1..];
        } else {
            out.push_str("\u{1b}[");
            rest = &rest[at + 2..];
        }
    }
    out.push_str(rest);
    out
}

fn last_paragraph(tail: &VecDeque<String>) -> Option<String> {
    let end = tail.iter().rposition(|line| !js::is_blank(line))?;
    let start = tail.iter().take(end).rposition(|line| js::is_blank(line)).map_or(0, |blank| blank + 1);
    let lines: Vec<&str> = tail.range(start..=end).map(String::as_str).collect();
    Some(detail_of(js::trim(&lines.join("\n"))))
}

impl AgentParser for TextParser {
    fn kind(&self) -> ParserKind {
        ParserKind::Text
    }

    fn expects_terminal(&self) -> bool {
        false
    }

    fn feed(&mut self, line: &str) -> Vec<ParsedEvent> {
        let mut clean = without_colours(line);
        if clean.ends_with('\r') {
            clean.pop();
        }
        let events = plain_line(&clean);
        self.summary.take();
        self.tail.push_back(clean);
        if self.tail.len() > TAIL_LINES {
            self.tail.pop_front();
        }
        events
    }

    fn usage(&self) -> RunUsage {
        RunUsage::default()
    }

    fn session_id(&self) -> Option<&str> {
        None
    }

    fn session_saved(&self) -> Option<bool> {
        None
    }

    fn resolved_model(&self) -> Option<&str> {
        None
    }

    fn summary(&self) -> Option<&str> {
        self.summary.get_or_init(|| last_paragraph(&self.tail)).as_deref()
    }

    fn terminal(&self) -> Option<&Terminal> {
        None
    }

    fn failure(&self) -> Option<&ParsedFailure> {
        None
    }
}
