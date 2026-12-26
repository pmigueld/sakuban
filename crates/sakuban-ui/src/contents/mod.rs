mod legacy;
mod rows;
mod tree;

use std::cell::{OnceCell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::sync::Arc;

use rune::{Cx, El, TextEdit, Tx, col, row};
use sakuban_core::{SpecWorkspace, text::is_blank};

pub use rows::{ContentsRow, ContentsRows, Folded, contents_rows, row_key};

use crate::kit::{icon_button, icons, label, scroll_area, text_field};
use crate::state::{AppState, Layout, View};
use crate::store::{self, legacy::LegacyDocument, runs::RunBadge};
use crate::theme::Look;

const NEW_TITLE: &str = "new-chapter-title";
const NEW_CHAPTER: &str = "new-chapter";
const FILE_NAME: &str = "chapter-file-name";

struct Known {
    spec: Arc<SpecWorkspace>,
    runs: Rc<BTreeMap<String, RunBadge>>,
    selected: Option<String>,
    viewed: Option<String>,
    closed: BTreeSet<String>,
    rows: Rc<ContentsRows>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum NewChapter {
    #[default]
    Closed,
    Naming,
}

#[derive(Default)]
pub struct State {
    closed: BTreeSet<String>,
    new_chapter: NewChapter,
    new_title: TextEdit,
    renaming: Option<String>,
    file_name: TextEdit,
    legacy: OnceCell<Option<LegacyDocument>>,
    known: RefCell<Option<Known>>,
}

impl AppState {
    pub fn contents_rows(&self) -> Rc<ContentsRows> {
        let ui = &self.contents_ui;
        let viewed = self.viewed.as_ref().filter(|_| self.view == View::Document && self.layout == Layout::Page);
        let runs = self.run_badges();
        let mut known = ui.known.borrow_mut();
        let same = |known: &&Known| {
            Arc::ptr_eq(&known.spec, &self.spec)
                && Rc::ptr_eq(&known.runs, &runs)
                && known.selected == self.selected
                && known.viewed.as_ref() == viewed
                && known.closed == ui.closed
        };
        if let Some(known) = known.as_ref().filter(same) {
            return known.rows.clone();
        }
        let rows = Rc::new(contents_rows(&self.spec, self.selected.as_deref(), viewed.map(String::as_str), &ui.closed, &runs));
        *known = Some(Known {
            spec: self.spec.clone(),
            runs,
            selected: self.selected.clone(),
            viewed: viewed.cloned(),
            closed: ui.closed.clone(),
            rows: rows.clone(),
        });
        rows
    }
}

pub fn follow(state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    let spec = &state.spec;
    state.contents_ui.renaming.take_if(|key| spec.chapter(key).is_none()).is_some()
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx).on_chrome();
    let c = &look.color;
    let add = icon_button(look, NEW_CHAPTER, &icons::PLUS, "New chapter").small().on_press(name_a_new_chapter).el();
    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .px(12.0)
        .pt(12.0)
        .pb(4.0)
        .min_h(40.0)
        .child(label(look, "Contents"))
        .children((!state.read_only).then_some(add));
    let naming = state.contents_ui.new_chapter == NewChapter::Naming;
    let list = col().w_full().px(8.0).pb(16.0).child(tree::view(state, cx, look)).children(naming.then(|| new_chapter_field(state, look)));
    col()
        .key("contents")
        .role("navigation")
        .label("Contents")
        .w_full()
        .h_full()
        .fill(c.chrome)
        .border_sides([0.0, 1.0, 0.0, 0.0], c.rule)
        .child(header)
        .child(scroll_area(look, "contents-scroll", list))
        .children((!state.read_only).then(|| legacy::view(state, look)).flatten())
}

fn name_a_new_chapter(state: &mut AppState, tx: &mut Tx) {
    state.contents_ui.new_chapter = NewChapter::Naming;
    tx.focus_when_shown(NEW_TITLE, true);
    tx.scroll_into_view(NEW_TITLE);
}

fn close_new_chapter(state: &mut AppState) {
    state.contents_ui.new_chapter = NewChapter::Closed;
    state.contents_ui.new_title = TextEdit::default();
}

fn new_chapter_field(state: &AppState, look: &'static Look) -> El {
    let field = text_field(look, NEW_TITLE, "New chapter title", &state.contents_ui.new_title, |state| &mut state.contents_ui.new_title)
        .small()
        .placeholder("Chapter title")
        .on_submit(|state, tx| {
            let title = state.contents_ui.new_title.text.clone();
            close_new_chapter(state);
            store::create_chapter(state, tx, &title, None, |_, _, _| {});
        })
        .on_escape(|state, tx| {
            close_new_chapter(state);
            tx.focus(NEW_CHAPTER, true);
        })
        .el()
        .on_focus_change(|state: &mut AppState, focused, _: &mut Tx| {
            if !focused && is_blank(&state.contents_ui.new_title.text) {
                close_new_chapter(state);
            }
        });
    col().key("new-chapter-form").w_full().px(4.0).pt(8.0).child(field)
}
