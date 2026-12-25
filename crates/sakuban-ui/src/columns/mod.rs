pub mod align;
mod canvas;
mod card;
pub mod gesture;
mod moves;
pub mod rows;
mod scene;
mod stand_in;
mod waiting;

use std::collections::BTreeMap;

use rune::{Cx, El, Live, Tx};

use self::align::Align;
use self::gesture::{Gesture, GestureEvent};
pub use self::rows::card_key;
pub use self::scene::Work;
use crate::state::{AppState, Layout, Phase, View};
use crate::store;

#[derive(Default)]
struct Line {
    offset: f32,
    max: f32,
    align: Align,
}

struct Ghost(Live<[f32; 2]>);

impl Default for Ghost {
    fn default() -> Self {
        Self(Live::new([0.0, 0.0]))
    }
}

#[derive(Default)]
pub struct State {
    pub gesture: Gesture,
    ghost: Ghost,
    across: f32,
    aligned: Option<u64>,
    lines: BTreeMap<usize, Line>,
    kept: scene::Kept,
}

impl State {
    pub fn work(&self) -> Work {
        self.kept.work()
    }

    pub fn is_aligned(&self) -> bool {
        self.lines.values().all(|line| line.align.rests())
    }
}

fn choose(state: &mut AppState, tx: &mut Tx, reference: &str) {
    if state.columns_ui.gesture == Gesture::Settling || state.selected.as_deref() == Some(reference) {
        tx.live_only();
    } else {
        store::select(state, tx, Some(reference), true);
    }
}

pub fn focus_selected(state: &AppState, tx: &mut Tx) {
    if let Some(selected) = &state.selected {
        tx.focus_when_shown(card_key(selected), true);
    }
}

fn shows(state: &AppState) -> bool {
    state.phase == Phase::Ready && state.view == View::Document && (state.layout == Layout::Columns || state.spec.chapters.is_empty())
}

pub fn follow(state: &mut AppState, _now: f64, tx: &mut Tx) -> bool {
    if !shows(state) {
        state.columns_ui = State::default();
        return false;
    }
    let _ = state.columns_ui.gesture.on(GestureEvent::Settled);
    canvas::settle(state, tx);
    if state.spec.chapters.is_empty() && !state.read_only && state.editing.is_none() {
        store::open_first_card(state, tx);
        return true;
    }
    false
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx);
    if state.spec.chapters.is_empty() { waiting::view(state, cx, look) } else { canvas::view(state, cx, look) }
}
