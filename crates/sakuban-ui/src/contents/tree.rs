use std::f32::consts::FRAC_PI_2;
use std::rc::Rc;

use rune::{Curve, Cx, El, GrowthSpec, Key, KeyEvent, Mods, Shadow, TextEdit, TextStyle, Tx, col, el, icon, row, text};

use super::{ContentsRow, ContentsRows, FILE_NAME, Folded};
use crate::kit::{Align, Entry, Question, Status, icon_button, icons, item, menu, status_dot, text_field};
use crate::state::AppState;
use crate::store::{self, plural, runs::RunBadge};
use crate::theme::Look;

const TREE: &str = "contents-tree";
const INDENT: f32 = 13.6;
const ROW: f32 = 26.0;
const CHAPTER_GAP: f32 = 4.0;
const QUICK: Curve = Curve::ease_in_out(0.12);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Actions {
    Absent,
    OnHover,
    Open,
    Always,
}

pub(super) fn view(state: &AppState, cx: &Cx<AppState>, look: &'static Look) -> El {
    let rows = state.contents_rows();
    let touch = cx.hover_none();
    let [keyed, built, named, walked] = [(); 4].map(|()| Rc::clone(&rows));
    let selected = rows.selected().map(|row| row.key.clone());
    col()
        .key(TREE)
        .role("tree")
        .label("Chapters and sections")
        .w_full()
        .growth(GrowthSpec::default())
        .virtual_rows(
            rows.rows.len(),
            ROW,
            move |_: &AppState, at| keyed.rows[at].key.clone().into(),
            move |state: &AppState, at| line(state, look, &built.rows[at], touch),
        )
        .virtual_row_labels(move |_: &AppState, at| named.rows[at].title.clone().into())
        .focus_group()
        .focus_group_memory(true)
        .reveal_selected(true)
        .virtual_selected_row(selected.as_deref())
        .on_key(move |state: &mut AppState, event: &KeyEvent, tx: &mut Tx| walk(state, &walked, event, tx))
}

fn go_to(rows: &ContentsRows, at: usize, tx: &mut Tx) {
    if let Some(row) = rows.rows.get(at) {
        tx.scroll_into_view_in(TREE, row.key.clone());
        tx.focus_when_shown_in(TREE, row.key.clone(), true);
    }
}

fn walk(state: &mut AppState, rows: &ContentsRows, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Mods { cmd, alt, ctrl, logo, .. } = event.mods;
    let Some((at, row)) = tx.focused().and_then(|key| rows.row(key)) else { return false };
    if cmd || alt || ctrl || logo {
        return false;
    }
    let fold = row.chapter.as_ref().filter(|_| row.branch);
    match (&event.key, fold) {
        (Key::Right, Some(Folded { chapter, open: false, .. })) => set_open(state, chapter, true),
        (Key::Right, _) if row.branch => go_to(rows, at + 1, tx),
        (Key::Left, Some(Folded { chapter, open: true, .. })) => set_open(state, chapter, false),
        (Key::Left, _) => {
            if let Some(parent) = row.parent {
                go_to(rows, parent, tx);
            }
        }
        (Key::Right, _) => {}
        (Key::Text(typed), _) if typed == "*" => {
            if row.chapter.is_some() {
                state.contents_ui.closed.clear();
            }
        }
        _ => return false,
    }
    true
}

fn set_open(state: &mut AppState, chapter: &str, open: bool) {
    if open {
        state.contents_ui.closed.remove(chapter);
    } else {
        state.contents_ui.closed.insert(chapter.into());
    }
}

fn line(state: &AppState, look: &'static Look, row: &ContentsRow, touch: bool) -> El {
    let folded = row.chapter.as_ref();
    let renaming = folded.is_some_and(|folded| state.contents_ui.renaming.as_ref() == Some(&folded.chapter));
    let shown = match folded {
        Some(_) if renaming || state.read_only => Actions::Absent,
        Some(_) if touch => Actions::Always,
        Some(_) if state.popup_open(&menu_key(row)) => Actions::Open,
        Some(_) => Actions::OnHover,
        None => Actions::Absent,
    };
    let actions = folded.filter(|_| shown != Actions::Absent).map(|folded| actions(state, look, row, folded, shown));
    let mut line = col()
        .key(row.key.clone())
        .role("treeitem")
        .label(row.title.clone())
        .level(row.level)
        .position_in_set(row.position, row.siblings)
        .a11y_selected(row.selected)
        .focusable(true)
        .no_focus_ring()
        .hover_group()
        .w_full()
        .pl((row.level - 1) as f32 * INDENT)
        .child(if renaming { rename_field(state, look) } else { label(look, row, shown) })
        .children(actions);
    if let Some(folded) = folded {
        line = line.pt(CHAPTER_GAP);
        if row.branch {
            line = line.expanded(folded.open);
        }
    }
    if let Some(described) = said_of(row) {
        line = line.description(described);
    }
    if renaming {
        return line;
    }
    let opens = row.opens.clone();
    line.on_press(move |state: &mut AppState, tx: &mut Tx| {
        if let Some(reference) = opens.as_ref().filter(|reference| state.spec.section(reference).is_some()) {
            store::select(state, tx, Some(reference), true);
        }
    })
}

fn said_of(row: &ContentsRow) -> Option<String> {
    let runs = row.runs.map(|runs| {
        let counted = plural(runs.count, "run");
        if runs.active { format!("{counted}, one in progress") } else { counted }
    });
    let status = row.status.map(|status| Status::from(status).name().to_owned());
    let parts: Vec<String> = status.into_iter().chain(runs).collect();
    (!parts.is_empty()).then(|| parts.join(", "))
}

fn menu_key(line: &ContentsRow) -> String {
    line.key.replacen("contents-", "actions-menu-", 1)
}

fn label(look: &'static Look, line: &ContentsRow, actions: Actions) -> El {
    let c = &look.color;
    let (ink, ink_3) = match (line.selected, line.here || line.lineage || line.chapter.is_some()) {
        (true, _) => (c.ink, c.ink_2),
        (false, true) => (c.ink, c.ink_3),
        (false, false) => (c.ink_2, c.ink_3),
    };
    let font = match (&line.chapter, line.selected) {
        (Some(_), _) => look.text.ui_strong,
        (None, selected) => TextStyle { size: 12.5, line_height: 18.75, weight: if selected { 600.0 } else { 400.0 }, ..look.text.ui },
    };
    let makes_room = |mark: El| match actions {
        Actions::OnHover => mark.group_opacity(1.0, 0.0).group_motion(QUICK, QUICK),
        Actions::Open => mark.opacity(0.0),
        Actions::Absent | Actions::Always => mark,
    };
    let mut shown = row().w_full().min_h(ROW).px(8.0).gap(5.6).center_y().radius(look.radius.control).focus_ring(2.0, -2.0, c.focus).help(line.tip.clone());
    shown = if line.selected { shown.fill(c.quiet_active) } else { shown.hover_fill(c.quiet_hover) };
    if line.here {
        shown = shown.box_shadow(Shadow { x: 2.0, color: ink_3, inset: true, ..Shadow::default() });
    }
    if actions == Actions::Always {
        shown = shown.pr(28.0);
    }
    shown
        .children(line.chapter.as_ref().filter(|_| line.branch).map(|folded| chevron(look, folded)))
        .child(text(line.title.clone()).font(font).color(ink).group_color(c.ink).truncate().grow(1.0).min_w(0.0).a11y_hidden())
        .children(line.runs.filter(|runs| runs.count > 0).map(|runs| makes_room(run_count(look, runs, ink_3))))
        .children(line.status.map(|status| {
            let status = Status::from(status);
            makes_room(status_dot(look, status).help(status.name()))
        }))
}

fn run_count(look: &Look, runs: RunBadge, ink: rune::Color) -> El {
    row()
        .center_y()
        .gap(4.0)
        .help(plural(runs.count, "run"))
        .a11y_hidden()
        .children(runs.active.then(|| status_dot(look, Status::Running)))
        .child(text(runs.count.to_string()).font(TextStyle { size: 10.5, line_height: 15.0, ..look.text.code }).color(ink))
}

fn chevron(look: &Look, folded: &Folded) -> El {
    let (chapter, open) = (folded.chapter.clone(), folded.open);
    el().key(format!("fold-{}", chapter.replace('%', "%25").replace('/', "%2F")))
        .size(13.0, ROW)
        .center()
        .focusable(false)
        .a11y_hidden()
        .on_press(move |state: &mut AppState, _: &mut Tx| set_open(state, &chapter, !open))
        .child(icon(&icons::CHEVRON_RIGHT, 13.0).color(look.color.ink_3).rotate(if open { FRAC_PI_2 } else { 0.0 }).rotate_motion(Curve::ease_in_out(0.15)))
}

fn rename_field(state: &AppState, look: &'static Look) -> El {
    let done = |state: &mut AppState, tx: &mut Tx| {
        if let Some(key) = state.contents_ui.renaming.take() {
            tx.focus_when_shown_in(TREE, super::row_key("chapter", &key), true);
        }
    };
    let field = text_field(look, FILE_NAME, "Chapter file name", &state.contents_ui.file_name, |state| &mut state.contents_ui.file_name)
        .small()
        .mono()
        .on_submit(move |state, tx| {
            let Some(key) = state.contents_ui.renaming.clone() else { return };
            let path = state.contents_ui.file_name.text.clone();
            done(state, tx);
            store::rename_chapter(state, tx, &key, &path);
        })
        .on_escape(done)
        .el()
        .on_focus_change(|state: &mut AppState, focused, _: &mut Tx| {
            if !focused {
                state.contents_ui.renaming = None;
            }
        });
    col().w_full().px(4.0).py(2.0).child(field)
}

fn start_renaming(state: &mut AppState, tx: &mut Tx, chapter: &str, path: &str) {
    state.contents_ui.file_name = TextEdit::new(path);
    state.contents_ui.renaming = Some(chapter.into());
    tx.focus_when_shown(FILE_NAME, true);
}

fn ask_to_delete(state: &mut AppState, chapter: &str, path: &str) {
    let key = chapter.to_owned();
    let delete = store::unless_changed(state, chapter, move |state, tx| store::delete_chapter(state, tx, &key));
    state.ask(Question::new("Delete this chapter?", format!("{path} is removed from disk."), "Delete chapter", delete).danger());
}

fn actions(state: &AppState, look: &'static Look, line: &ContentsRow, folded: &Folded, shown: Actions) -> El {
    let menu_key = menu_key(line);
    let with_chapter = |act: fn(&mut AppState, &mut Tx, &str, &str)| {
        let Folded { chapter, path, .. } = folded.clone();
        move |state: &mut AppState, tx: &mut Tx| act(state, tx, &chapter, &path)
    };
    let entries = vec![
        item("rename", "Rename file", with_chapter(start_renaming)).icon(&icons::PENCIL).into(),
        Entry::Rule,
        item("delete", "Delete chapter", with_chapter(|state, _, chapter, path| ask_to_delete(state, chapter, path))).icon(&icons::TRASH_2).danger().into(),
    ];
    let trigger = icon_button(look, line.key.replacen("contents-", "actions-", 1), &icons::ELLIPSIS, format!("Actions for {}", line.title));
    let trigger = trigger.small().lit(state.popup_open(&menu_key)).el().focus_group_item(false);
    let button = row().pin(None, Some(CHAPTER_GAP + 1.0), Some(4.0), None).child(menu(look, state, &menu_key, trigger, Align::End, entries));
    if shown == Actions::OnHover { button.group_opacity(0.0, 1.0).group_motion(QUICK, QUICK) } else { button }
}
