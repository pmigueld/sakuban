use crate::kit;
use crate::theme::Look;
use rune::{El, Span, memo, text};
use sakuban_core::{DiffKind, diff_slices};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordChangeKind {
    Same,
    Add,
    Del,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordChange {
    pub kind: WordChangeKind,
    pub text: String,
}
fn tokens(mut s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    while !s.is_empty() {
        let mut chars = s.chars();
        let first = chars.next().unwrap();
        let word = |c: char| c.is_ascii_alphanumeric() || matches!(c,'_'|'À'..='Ö'|'Ø'..='ö'|'ø'..='˿'|'Ḁ'..='ỿ');
        let space = |c: char| c.is_whitespace() && !matches!(c, '\r' | '\n');
        let len = if s.starts_with("\r\n") {
            2
        } else if word(first) {
            s.find(|c| !word(c)).unwrap_or(s.len())
        } else if space(first) {
            s.find(|c| !space(c)).unwrap_or(s.len())
        } else {
            first.len_utf8()
        };
        out.push(&s[..len]);
        s = &s[len..];
    }
    out
}
pub fn word_changes(before: &str, after: &str) -> Vec<WordChange> {
    use WordChangeKind::*;
    let mut old = tokens(before).into_iter();
    let mut new = tokens(after).into_iter();
    diff_slices(old.as_slice(), new.as_slice())
        .into_iter()
        .map(|part| {
            let (kind, text) = match part.kind {
                DiffKind::Same => {
                    old.by_ref().take(part.count).for_each(drop);
                    (Same, new.by_ref().take(part.count).collect())
                }
                DiffKind::Added => (Add, new.by_ref().take(part.count).collect()),
                DiffKind::Removed => (Del, old.by_ref().take(part.count).collect()),
            };
            WordChange { kind, text }
        })
        .collect()
}
pub fn text_diff(look: &'static Look, key: &str, before: &str, after: &str) -> El {
    memo(format!("words-{key}"), (before, after, look.id), || written(look, before, after))
}

fn written(look: &Look, before: &str, after: &str) -> El {
    let c = &look.color;
    if before == after {
        return text("No difference.").font(look.text.small).color(c.ink_3);
    }
    let mut value = String::new();
    let mut spans = Vec::new();
    let mut strikes = Vec::new();
    for change in word_changes(before, after) {
        let start = value.len();
        value.push_str(&change.text);
        let ground = match change.kind {
            WordChangeKind::Same => continue,
            WordChangeKind::Add => c.ok.alpha(0.2),
            WordChangeKind::Del => {
                strikes.push((start, value.len(), Some(c.ink)));
                c.bad.alpha(0.18)
            }
        };
        spans.push(Span::new(start, value.len()).color(c.ink).bg(ground, 0.0));
    }
    kit::mono_block(look, value).spans(spans).strikes(strikes)
}
