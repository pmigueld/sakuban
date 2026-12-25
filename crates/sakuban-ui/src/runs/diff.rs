use crate::{state::AppState, theme::Look};
use rune::{El, col, text};
use std::rc::Rc;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffLineKind {
    File,
    Hunk,
    Add,
    Del,
    Context,
    Meta,
}
#[derive(Debug, Clone)]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub text: String,
}
#[derive(Debug, Clone, Default)]
pub struct Diff {
    pub lines: Rc<[DiffLine]>,
    body: Rc<[usize]>,
}
impl Diff {
    pub fn parse(patch: &str) -> Self {
        use DiffLineKind::*;
        let mut hunk = false;
        let mut lines = Vec::new();
        let mut body = Vec::new();
        for raw in patch.split('\n') {
            let (kind, value) = if let Some(path) = raw.strip_prefix("diff --git ") {
                hunk = false;
                (File, path.split_once(" b/").map(|(_, b)| b).filter(|s| !s.is_empty()).unwrap_or(path))
            } else if raw.starts_with("@@") {
                hunk = true;
                (Hunk, raw)
            } else if !hunk {
                if !["Binary files", "rename from", "rename to", "deleted file", "new file"].iter().any(|prefix| raw.starts_with(prefix)) {
                    continue;
                }
                (Meta, raw)
            } else {
                (
                    match raw.as_bytes().first() {
                        Some(b'+') => Add,
                        Some(b'-') => Del,
                        Some(b' ') => Context,
                        Some(b'\\') => Meta,
                        _ => continue,
                    },
                    raw,
                )
            };
            if kind != File {
                body.push(lines.len())
            }
            lines.push(DiffLine { kind, text: value.into() });
        }
        Self { lines: lines.into(), body: body.into() }
    }
}
pub fn diff_view(look: &'static Look, key: &str, diff: &Diff, hide_file_names: bool) -> El {
    let c = &look.color;
    if diff.lines.is_empty() {
        return text("No changes.").font(look.text.small).color(c.ink_3);
    }
    let diff = diff.clone();
    let count = if hide_file_names { diff.body.len() } else { diff.lines.len() };
    let height = look.text.code.line_height;
    col().key(key.to_owned()).w_full().h(height * count.min(20) as f32).scroll_xy().fill(c.code_bg).virtual_rows::<AppState>(
        count,
        height,
        |_, i| i.to_string().into(),
        move |_, i| {
            use DiffLineKind::*;
            let line = &diff.lines[if hide_file_names { diff.body[i] } else { i }];
            let ink = match line.kind {
                Add => c.ok,
                Del => c.bad,
                Hunk => c.accent_ink,
                Meta => c.ink_3,
                _ => c.ink,
            };
            let s = &line.text;
            let shown = if s.len() > 4096 { format!("{}… [{} bytes]", &s[..s.floor_char_boundary(4096)], s.len()) } else { s.clone() };
            let row = text(shown).font(look.text.code).nowrap().color(ink).px(6.0).h(height);
            match line.kind {
                Add | Del | Hunk => row.fill(ink.alpha(0.08)),
                File => row.fill(c.panel),
                _ => row,
            }
        },
    )
}
