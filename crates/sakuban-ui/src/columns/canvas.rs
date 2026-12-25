use std::hash::{DefaultHasher, Hash, Hasher};
use std::rc::Rc;

use rune::{Current, Cursor, Cx, Drag, DragAutoScroll, El, GrowthSpec, PointerButton, ScrollPos, ScrollSource, ScrollSpec, Tx, col, icon, row, text};
use sakuban_core::{DropPreview, Section};

use super::align::{Align, AlignEffect, AlignEvent, Goal, Motion, Sight, Span};
use super::card::{self, Shown};
use super::gesture::{Aim, Gesture, Grip};
use super::rows::Lane;
use super::scene::Scene;
use super::stand_in::new_chapters;
use super::{Lines, moves};
use crate::document::{EditorPlace, draft_editor};
use crate::kit::{self, icons};
use crate::state::AppState;
use crate::store;
use crate::theme::Look;

pub const CANVAS: &str = "columns-canvas";
const CANVAS_EDGE: f32 = 56.0;
const COLUMN_EDGE: f32 = 72.0;
const EDGE_SPEED: f32 = 1080.0;
const GHOST_OFFSET: f32 = 14.0;

pub fn column_key(depth: usize) -> String {
    format!("column-{depth}")
}

pub fn column_width(canvas: f32) -> f32 {
    (canvas / 3.0).clamp(256.0, 384.0)
}

struct Plan {
    version: u64,
    goal: Option<(Goal, f32)>,
}

fn version(state: &AppState, scene: &Scene, size: [f32; 2]) -> u64 {
    let mut hasher = DefaultHasher::new();
    let around = (state.contents_open, state.margin_open, size.map(f32::to_bits));
    (scene.revision, &scene.selected, state.editing_ref(), state.scroll_nonce, around, scene.lanes.len()).hash(&mut hasher);
    hasher.finish()
}

fn motion(line: &Lines) -> Motion {
    if line.version.is_some() { Motion::Glide } else { Motion::Jump }
}

fn run(state: &mut AppState, depth: usize, event: AlignEvent, tx: &mut Tx) {
    let line = state.columns_ui.lines.entry(depth).or_default();
    for effect in line.align.on(event) {
        match effect {
            AlignEffect::Scroll { top, motion: Motion::Glide } => tx.scroll_to(column_key(depth), 0.0, top),
            AlignEffect::Scroll { top, motion: Motion::Jump } => tx.scroll_to_instant(column_key(depth), 0.0, top),
            AlignEffect::Land { row, at } => tx.scroll_key_to(row, at),
        }
    }
}

fn look_at_goal(state: &AppState, depth: usize, expected: f32, tx: &mut Tx) {
    let Some(line) = state.columns_ui.lines.get(&depth) else { return };
    let Some(goal) = line.align.waits() else { return };
    let [first, last] = goal.ends().map(str::to_owned);
    let column = column_key(depth);
    let place = move |tx: &mut Tx, key: String, then: Box<dyn FnOnce(&mut AppState, Option<Span>, &mut Tx)>| {
        tx.read_layout(key, move |state: &mut AppState, rect, tx| {
            tx.live_only();
            then(state, rect.map(|[_, y, _, height]| Span { top: y, bottom: y + height }), tx);
        });
    };
    let seen = Rc::new(std::cell::Cell::new([None; 2]));
    for (at, key) in [column, first].into_iter().enumerate() {
        let seen = seen.clone();
        place(
            tx,
            key,
            Box::new(move |_, span, _| {
                let mut spans = seen.get();
                spans[at] = span;
                seen.set(spans);
            }),
        );
    }
    place(
        tx,
        last,
        Box::new(move |state, last, tx| {
            let [Some(view), first] = seen.get() else { return };
            let Some(line) = state.columns_ui.lines.get(&depth) else { return };
            let hidden = line.offset - view.top;
            let within = |span: Option<Span>| span.map(|span| Span { top: span.top + hidden, bottom: span.bottom + hidden });
            let sight = Sight { offset: line.offset, max: line.max, height: view.bottom - view.top, first: within(first), last: within(last), expected };
            run(state, depth, AlignEvent::Seen(sight), tx);
        }),
    );
}

fn column_drawn(state: &mut AppState, depth: usize, pos: ScrollPos, plan: &Plan, tx: &mut Tx) {
    tx.live_only();
    let line = state.columns_ui.lines.entry(depth).or_default();
    line.offset = pos.offset[1];
    line.max = pos.max[1];
    if line.version != Some(plan.version) {
        let motion = motion(line);
        line.version = Some(plan.version);
        if let Some((goal, _)) = &plan.goal {
            run(state, depth, AlignEvent::Ask { goal: goal.clone(), motion }, tx);
        }
    } else if matches!(pos.source, ScrollSource::Direct | ScrollSource::Momentum) {
        run(state, depth, AlignEvent::Interrupt, tx);
    }
    if let Some((_, expected)) = &plan.goal {
        look_at_goal(state, depth, *expected, tx);
    }
    moves::aim_again(state, tx);
}

fn canvas_drawn(state: &mut AppState, pos: ScrollPos, version: u64, selected: Option<usize>, width: f32, count: usize, tx: &mut Tx) {
    tx.live_only();
    eprintln!("canvas {pos:?} version {version} known {:?} selected {selected:?}", state.columns_ui.canvas.version);
    let ui = &mut state.columns_ui;
    ui.lines.retain(|depth, _| *depth < count);
    ui.canvas.offset = pos.offset[0];
    ui.canvas.max = pos.max[0];
    if ui.canvas.version != Some(version) {
        let motion = motion(&ui.canvas);
        ui.canvas.version = Some(version);
        if let Some(depth) = selected {
            let left = (depth as f32 * width).min(pos.max[0]);
            match motion {
                Motion::Glide => tx.scroll_to(CANVAS, left, 0.0),
                Motion::Jump => tx.scroll_to_instant(CANVAS, left, 0.0),
            }
        }
    }
    moves::aim_again(state, tx);
}

fn pans(el: El, state: &AppState, depth: Option<usize>, edge: f32) -> El {
    let gesture = &state.columns_ui.gesture;
    let panning = matches!(gesture, Gesture::Panning(_));
    let auto = DragAutoScroll::new(edge, EDGE_SPEED).on_pointer_drag(gesture.dragged().is_some());
    el.cursor(if panning { Cursor::Grabbing } else { Cursor::Grab }).scroll_drag_auto_scroll(auto).pointer_buttons([PointerButton::Middle]).on_drag(
        move |state: &mut AppState, drag: &mut Drag, tx: &mut Tx| {
            moves::dragged(state, drag, tx, |ui| Grip::Canvas {
                left: ui.canvas.offset,
                column: depth.map(|depth| (depth, ui.lines.get(&depth).map_or(0.0, |line| line.offset))),
            });
        },
    )
}

fn column(state: &AppState, shown: Shown, width: f32, padding: f32, plan: Plan) -> El {
    let lane = shown.lane.clone();
    let depth = lane.depth;
    let (count, keys, estimates) = (lane.rows.len(), lane.keys_version, lane.estimates_version);
    let [named, expected]: [Rc<Lane>; 2] = [lane.clone(), lane];
    let rows = col()
        .key("rows")
        .w_full()
        .growth(GrowthSpec::default())
        .virtual_rows_key_with(
            count,
            80.0,
            move |_: &AppState, at, emit| emit(&named.rows[at].key),
            move |state: &AppState, at| card::place(state, &shown, at),
        )
        .virtual_row_estimates(move |_: &AppState, at| expected.estimates[at])
        .virtual_rows_version(keys)
        .virtual_row_estimates_version(estimates);
    let column = col()
        .key(column_key(depth))
        .w(width)
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .on_scroll_offset_state(move |state: &mut AppState, pos: ScrollPos, tx: &mut Tx| column_drawn(state, depth, pos, &plan, tx))
        .child(col().w_full().py(padding).child(rows));
    pans(column, state, Some(depth), COLUMN_EDGE)
}

fn trail(look: &'static Look, scene: &Scene) -> El {
    let look = look.on_page();
    let c = &look.color;
    let strip = row().key("trail-strip").w_full().center_y().min_h(36.0).pt(8.0).px(10.0);
    let Some(section) = scene.selected.as_deref().and_then(|selected| scene.spec.section(selected)) else { return strip };
    let mut path: Vec<&Section> = scene.spec.ancestors(section);
    path.push(section);
    let last = path.len() - 1;
    let steps = path.into_iter().enumerate().flat_map(|(at, section)| {
        let reference = section.reference.clone();
        let current = at == last;
        let font = rune::TextStyle { weight: if current { 600.0 } else { 400.0 }, ..look.text.small };
        let name = text(section.title.clone()).font(font).color(if current { c.ink } else { c.ink_2 }).group_color(c.ink).truncate().a11y_hidden();
        let step = row()
            .key(format!("step-{at}"))
            .role("button")
            .label(section.title.clone())
            .focusable(true)
            .max_w(208.0)
            .min_w(0.0)
            .shrink()
            .px(6.0)
            .py(2.0)
            .radius(look.radius.pill)
            .hover_group()
            .hover_fill(c.quiet_hover)
            .on_press(move |state: &mut AppState, tx: &mut Tx| store::select(state, tx, Some(&reference), true))
            .child(name);
        let mark = (at > 0).then(|| icon(&icons::CHEVRON_RIGHT, 11.0).color(c.ink_3).a11y_hidden());
        mark.into_iter().chain([if current { step.current(Current::True) } else { step }])
    });
    let pill = row()
        .key("trail")
        .role("navigation")
        .label("Path to the selected section")
        .center_y()
        .min_w(0.0)
        .shrink()
        .px(4.0)
        .py(2.0)
        .radius(look.radius.pill)
        .fill(c.pop)
        .border(1.0, c.pop_border)
        .children(steps);
    strip.child(look.shadow.pop.into_iter().fold(pill, El::box_shadow))
}

fn ghost(state: &AppState, look: &'static Look) -> Option<El> {
    let look = look.on_page();
    let c = &look.color;
    let gesture = &state.columns_ui.gesture;
    let section = state.spec.section(gesture.dragged()?)?;
    let font = rune::TextStyle { size: 12.8, line_height: 17.3, ..look.text.ui };
    let hashes = |level: u8| "#".repeat(level.into());
    let level = match gesture.aim() {
        Some(Aim { preview: DropPreview::Allowed { from_level, to_level, .. }, .. }) if from_level == to_level => Some(hashes(*to_level)),
        Some(Aim { preview: DropPreview::Allowed { from_level, to_level, .. }, .. }) => Some(format!("{} → {}", hashes(*from_level), hashes(*to_level))),
        _ => None,
    };
    let (place, ink) = match gesture.aim() {
        Some(aim) => {
            let title = state.spec.section(&aim.over).map_or("", |over| &over.title);
            (aim.preview.text(aim.placement, title), if aim.allowed() { c.ink } else { c.bad })
        }
        None => ("Move over a card to choose where it goes".to_owned(), c.ink_2),
    };
    let ghost = col()
        .key("drag-ghost")
        .pin(Some(GHOST_OFFSET), Some(GHOST_OFFSET), None, None)
        .live_offset(&state.columns_ui.ghost.0)
        .inert()
        .a11y_hidden()
        .min_w(160.0)
        .max_w(288.0)
        .gap(3.2)
        .px(10.4)
        .py(8.0)
        .radius(look.radius.pop)
        .fill(c.pop)
        .border(1.0, c.pop_border)
        .child(text(section.title.clone()).key("ghost-title").font(rune::TextStyle { weight: 650.0, ..font }).color(c.ink).truncate())
        .children(level.map(|level| text(level).key("ghost-level").font(look.text.code_small).color(c.ink_2)))
        .child(text(place).key("ghost-place").font(font).color(ink).wrap());
    Some(look.shadow.pop.into_iter().fold(ghost, El::box_shadow))
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>, look: &'static Look) -> El {
    let scene = state.columns_ui.kept.scene(state);
    let (window_width, window_height) = cx.window_size();
    let [canvas_width, canvas_height] = cx.layout_size(CANVAS).unwrap_or([window_width, window_height]);
    let width = column_width(canvas_width);
    let side = ((canvas_width - width) / 2.0).max(0.0);
    let padding = (window_height * 0.46).round();
    let version = version(state, &scene, [canvas_width, canvas_height]);
    let editing = state.editing_ref().filter(|_| !state.read_only).and_then(|reference| state.spec.section(reference)).map(|section| section.depth);
    let mut editor = editing.map(|_| draft_editor(state, cx, EditorPlace::Card));
    let columns = scene.lanes.iter().map(|lane| {
        let editor = if editing == Some(lane.depth) { editor.take() } else { None };
        let shown = Shown { look, scene: scene.clone(), lane: lane.clone(), editor };
        column(state, shown, width, padding, Plan { version, goal: scene.goal(lane) })
    });
    let columns: Vec<El> = columns.collect();
    let (selected, count) = (scene.selected_depth(), scene.lanes.len());
    let gap = |key: &str| col().key(key).w(side).h_full();
    let canvas = row()
        .key(CANVAS)
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll_x()
        .on_scroll_offset_state(move |state: &mut AppState, pos: ScrollPos, tx: &mut Tx| canvas_drawn(state, pos, version, selected, width, count, tx))
        .child(row().h_full().child(gap("before")).children(columns).child(gap("after")));
    let frame = col()
        .key("columns")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .fill(look.color.desk)
        .child(trail(look, &scene))
        .child(pans(canvas, state, None, CANVAS_EDGE))
        .children(new_chapters(state, look, EditorPlace::Card));
    match ghost(state, look) {
        Some(ghost) => frame.portal(kit::POPUPS, ghost),
        None => frame,
    }
}

pub fn is_resting(align: &Align) -> bool {
    align.waits().is_none()
}
