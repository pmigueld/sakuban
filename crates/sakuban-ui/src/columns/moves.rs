use rune::{Drag, Phase, Picked, Tx};
use sakuban_core::preview_drop;

use super::canvas::{CANVAS, column_key};
use super::gesture::{Aim, Gesture, GestureEffect, GestureEvent, Grip, Press};
use super::stand_in::placement_at;
use super::{State, rows};
use crate::state::AppState;
use crate::store;

fn step(state: &mut AppState, event: GestureEvent, tx: &mut Tx) {
    let gesture = &mut state.columns_ui.gesture;
    let marks = |gesture: &Gesture| (gesture.dragged().map(str::to_owned), gesture.aim().cloned(), gesture.held());
    let before = marks(gesture);
    let effects = gesture.on(event);
    let unchanged = marks(gesture) == before;
    let mut dropped = false;
    for effect in effects {
        match effect {
            GestureEffect::ScrollCanvas(left) => tx.scroll_to_x(CANVAS, left),
            GestureEffect::ScrollColumn(depth, top) => tx.scroll_to_y(column_key(depth), top),
            GestureEffect::Follow(at) => {
                state.columns_ui.ghost.0.set(at);
            }
            GestureEffect::Drop { reference, over, placement } => {
                dropped = true;
                store::drop_section(state, tx, &reference, &over, placement, store::done);
            }
        }
    }
    if unchanged && !dropped {
        tx.live_only();
    }
}

fn aim(state: &AppState, dragged: &str, stack: &[Picked], [x, y]: [f32; 2]) -> Option<Aim> {
    let (over, [left, top, width, height]) = stack.iter().find_map(|picked| Some((rows::card_of(picked.key()?)?, picked.rect())))?;
    let placement = placement_at(x - left, y - top, width, height);
    match state.columns_ui.gesture.aim() {
        Some(known) if known.over == over && known.placement == placement => Some(known.clone()),
        _ => Some(Aim { preview: preview_drop(&state.spec, dragged, &over, placement), over, placement }),
    }
}

fn aimed(state: &AppState, at: [f32; 2], tx: &mut Tx, then: fn([f32; 2], Option<Aim>) -> GestureEvent) {
    let reference = match &state.columns_ui.gesture {
        Gesture::Pressed(Press { grip: Grip::Head { reference }, .. }) | Gesture::Dragging { reference, .. } => reference.clone(),
        _ => return,
    };
    tx.elements_at_in(CANVAS, at[0], at[1], move |state: &mut AppState, stack, tx| {
        let aim = aim(state, &reference, &stack, at);
        step(state, then(at, aim), tx);
    });
}

pub fn dragged(state: &mut AppState, drag: &mut Drag, tx: &mut Tx, grip: impl FnOnce(&State) -> Grip) {
    let at = drag.window_point();
    let aims = !matches!(state.columns_ui.gesture, Gesture::Panning(_) | Gesture::Pressed(Press { grip: Grip::Canvas { .. }, .. }));
    match drag.phase {
        Phase::Down if drag.touch() => tx.live_only(),
        Phase::Down => {
            let grip = grip(&state.columns_ui);
            step(state, GestureEvent::Press(Press { grip, at }), tx);
        }
        Phase::Up if drag.cancelled() => step(state, GestureEvent::Cancel, tx),
        Phase::Move if aims => {
            tx.live_only();
            aimed(state, at, tx, |at, aim| GestureEvent::Move { at, aim });
        }
        Phase::Up if aims => {
            tx.live_only();
            aimed(state, at, tx, |_, aim| GestureEvent::Release { aim });
        }
        Phase::Move => step(state, GestureEvent::Move { at, aim: None }, tx),
        Phase::Up => step(state, GestureEvent::Release { aim: None }, tx),
    }
}

pub fn aim_again(state: &AppState, tx: &mut Tx) {
    if let Gesture::Dragging { at, .. } = &state.columns_ui.gesture {
        aimed(state, *at, tx, |at, aim| GestureEvent::Move { at, aim });
    }
}
