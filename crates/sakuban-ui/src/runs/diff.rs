use crate::{state::AppState, theme::Look};
use rune::{El, GrowthSpec, Tx, col, row, text};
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
const LONGEST_SHOWN: usize = 4096;

pub fn diff_view(look: &'static Look, key: &str, diff: &Diff, hide_file_names: bool) -> El {
    let c = &look.color;
    if diff.lines.is_empty() {
        return text("No changes.").font(look.text.small).color(c.ink_3);
    }
    let shown = diff.clone();
    let index = move |at: usize| if hide_file_names { shown.body[at] } else { at };
    let count = if hide_file_names { diff.body.len() } else { diff.lines.len() };
    let lines = diff.lines.clone();
    let rows = col().key("lines").w_full().growth(GrowthSpec::default()).virtual_rows::<AppState>(
        count,
        look.text.code.line_height,
        |_, at| at.to_string().into(),
        move |_, at| diff_line(look, &lines, index(at)),
    );
    let sides = col().key("across").w_full().scroll_x().child(rows);
    col().key(key.to_owned()).w_full().min_w(0.0).radius(look.radius.control).clip_rounded(look.radius.control).border(1.0, c.rule).fill(c.card).child(sides)
}

fn diff_line(look: &'static Look, lines: &Rc<[DiffLine]>, at: usize) -> El {
    use DiffLineKind::*;
    let c = &look.color;
    let line = &lines[at];
    let (ink, fill) = match line.kind {
        Add => (c.ink, Some(c.ok.alpha(0.13))),
        Del => (c.ink, Some(c.bad.alpha(0.12))),
        Hunk => (c.info, Some(c.info.alpha(0.08))),
        File => (c.ink_2, Some(c.code_bg)),
        Meta => (c.ink_3, None),
        Context => (c.ink_2, None),
    };
    let written = |words: String| text(words).font(look.text.code).nowrap().color(ink);
    let row = row().w_full().h(look.text.code.line_height).center_y().gap(8.0).px(11.2);
    let row = match fill {
        Some(fill) => row.fill(fill),
        None => row,
    };
    if line.text.len() <= LONGEST_SHOWN {
        return row.child(written(line.text.clone()).selectable(true));
    }
    let start = &line.text[..line.text.floor_char_boundary(LONGEST_SHOWN)];
    let whole = lines.clone();
    let copy = text(format!("Copy the whole line ({} bytes)", line.text.len()))
        .key("copy-line")
        .role("button")
        .font(look.text.control_small)
        .color(c.accent)
        .focusable(true)
        .on_press(move |_: &mut AppState, tx: &mut Tx| tx.copy(whole[at].text.clone()));
    row.child(copy).child(written(format!("{start}…")).selectable(true))
}
