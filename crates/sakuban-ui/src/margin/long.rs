use super::*;
use rune::GrowthSpec;
use std::ops::Range;
use std::rc::Rc;

const PLAIN: usize = 4000;
const PIECE: usize = 1500;

pub fn pieces(body: &str, piece: usize) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < body.len() {
        let limit = body.floor_char_boundary((at + piece).min(body.len())).max(body.ceil_char_boundary(at + 1));
        let end = if limit == body.len() { limit } else { body[at..limit].rfind('\n').map_or(limit, |line| at + line + 1) };
        out.push(at..end);
        at = end;
    }
    out
}

pub(super) fn mono(l: L, key: &str, body: impl Into<Rc<str>>) -> El {
    let body = body.into();
    if body.len() <= PLAIN {
        return kit::mono_block(l, &*body);
    }
    let pieces = pieces(&body, PIECE);
    let look = l.id;
    let version = (pieces.len(), body.len(), look);
    let line = l.text.code.line_height;
    let rows = col()
        .key(format!("{key}-rows"))
        .w_full()
        .growth(GrowthSpec::default())
        .instant_changes()
        .selection_group(true)
        .virtual_rows(
            pieces.len(),
            line * PIECE as f32 / 45.,
            |_: &AppState, at| at.to_string().into(),
            move |_: &AppState, at| {
                let piece = &body[pieces[at].clone()];
                text(piece.strip_suffix('\n').unwrap_or(piece).to_owned()).font(l.text.code).color(l.color.ink).wrap().wrap_anywhere().selectable(true).w_full()
            },
        )
        .virtual_rows_version(version);
    col().key(key.to_owned()).w_full().px(13.6).py(12.).radius(l.radius.control).fill(l.color.code_bg).border(1., l.color.rule).child(rows)
}

pub(super) fn diff(l: L, key: &str, before: &str, after: &str) -> El {
    col().w_full().px(10.).py(8.).radius(l.radius.control).fill(l.color.code_bg).border(1., l.color.rule).child(rune::memo(
        key.to_owned(),
        (l.id, before, after),
        || crate::runs::text_diff(l, before, after),
    ))
}
