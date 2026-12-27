use rune::{Align, Cycle, El, Icon, LiveRegion, TextStyle, Tx, col, el, icon, row, text};

use sakuban_core::{RunStatus, SectionStatus};

use super::{Size, icon_button, icons};
use crate::state::AppState;
use crate::theme::Look;

const PULSE: Cycle = Cycle {
    period: 1.4,
    phase: 0.0,
    stops: &[(0.0, 1.0), (0.125, 0.9), (0.25, 0.675), (0.375, 0.45), (0.5, 0.35), (0.625, 0.45), (0.75, 0.675), (0.875, 0.9), (1.0, 1.0)],
    still: 1.0,
    fps: 30.0,
};
const COPIED_SECONDS: f64 = 1.5;

pub fn label(look: &Look, label: impl Into<String>) -> El {
    text(label.into()).font(look.text.label).color(look.color.ink_3).text_case(rune::TextCase::Uppercase)
}

pub fn meter(look: &Look, key: impl Into<String>, label: impl Into<String>, value: f32, most: f32) -> El {
    let share = if most > 0.0 { (value / most).clamp(0.0, 1.0) } else { 0.0 };
    row()
        .key(key.into())
        .role("meter")
        .label(label)
        .range_value(f64::from(value.min(most)), 0.0, f64::from(most))
        .w_full()
        .h(4.0)
        .radius(look.radius.pill)
        .clip_rounded(look.radius.pill)
        .fill(look.color.track)
        .children((share > 0.0).then(|| el().h_full().min_w(2.0).w_frac(share).radius(look.radius.pill).fill(look.color.viz)))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Status {
    Draft,
    Ready,
    InProgress,
    Done,
    Blocked,
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl Status {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Draft => "Draft",
            Self::Ready => "Ready",
            Self::InProgress => "In progress",
            Self::Done => "Done",
            Self::Blocked => "Blocked",
            Self::Queued => "Queued",
            Self::Running => "Running",
            Self::Succeeded => "Succeeded",
            Self::Failed => "Failed",
            Self::Cancelled => "Cancelled",
        }
    }
}

impl From<SectionStatus> for Status {
    fn from(status: SectionStatus) -> Self {
        match status {
            SectionStatus::Draft => Self::Draft,
            SectionStatus::Ready => Self::Ready,
            SectionStatus::InProgress => Self::InProgress,
            SectionStatus::Done => Self::Done,
            SectionStatus::Blocked => Self::Blocked,
        }
    }
}

impl From<RunStatus> for Status {
    fn from(status: RunStatus) -> Self {
        match status {
            RunStatus::Queued => Self::Queued,
            RunStatus::Running => Self::Running,
            RunStatus::Succeeded => Self::Succeeded,
            RunStatus::Failed => Self::Failed,
            RunStatus::Cancelled => Self::Cancelled,
        }
    }
}

pub fn status_dot(look: &Look, status: Status) -> El {
    let c = &look.color;
    let dot = el().size(7.0, 7.0).radius(look.radius.pill).a11y_hidden();
    match status {
        Status::Draft | Status::Queued => dot.border(1.5, c.ink_3),
        Status::Ready => dot.fill(c.info),
        Status::InProgress => dot.fill(c.warn),
        Status::Done | Status::Succeeded => dot.fill(c.ok),
        Status::Blocked | Status::Failed => dot.fill(c.bad),
        Status::Cancelled => dot.fill(c.ink_3),
        Status::Running => dot.fill(c.accent).cycle(PULSE),
    }
}

pub fn badge(look: &Look, label: impl Into<String>, glyph: Option<&'static Icon>) -> El {
    let c = &look.color;
    row()
        .h(22.0)
        .px(8.0)
        .gap(4.8)
        .center_y()
        .radius(look.radius.pill)
        .border(1.0, c.rule)
        .children(glyph.map(|glyph| icon(glyph, 12.0).color(c.ink_3).a11y_hidden()))
        .child(text(label.into()).font(look.text.small).color(c.ink_2).truncate())
}

pub fn count(look: &Look, count: usize) -> El {
    text(count.to_string()).font(look.text.tiny).color(look.color.ink_3)
}

pub fn key_hint(look: &Look, keys: &[&str]) -> El {
    let c = &look.color;
    row().gap(3.0).center_y().label(keys.join(" ")).children(keys.iter().map(|key| {
        row()
            .min_w(14.7)
            .h(18.75)
            .px(4.15)
            .center()
            .radius(look.radius.sm)
            .fill(c.control)
            .border_sides([1.0, 1.0, 2.0, 1.0], c.control_border)
            .box_shadow(look.shadow.control[0])
            .child(text(*key).font(look.text.code_small).color(c.ink_2).a11y_hidden())
    }))
}

pub fn labelled_row(look: &Look, name: impl Into<String>, value: El) -> El {
    row()
        .w_full()
        .items_start()
        .gap(12.0)
        .py(4.0)
        .child(text(name.into()).font(TextStyle { size: 11.0, line_height: 16.5, ..look.text.small }).color(look.color.ink_3).pt(2.0).w(88.0))
        .child(col().grow(1.0).min_w(0.0).child(value))
}

pub fn value(look: &Look, value: impl Into<String>) -> El {
    text(value.into()).font(TextStyle { size: 12.5, line_height: 18.75, ..look.text.ui }).color(look.color.ink).wrap().selectable(true)
}

pub fn empty_state(look: &Look, title: &str, body: &str, glyph: Option<&'static Icon>, action: Option<El>) -> El {
    let c = &look.color;
    col()
        .w_full()
        .items_center()
        .gap(6.0)
        .px(24.0)
        .py(28.0)
        .children(glyph.map(|glyph| icon(glyph, 20.0).color(c.ink_3).a11y_hidden()))
        .child(text(title).font(look.text.ui_strong).color(c.ink).wrap().align(Align::Center))
        .children((!body.is_empty()).then(|| text(body).font(look.text.control).color(c.ink_3).wrap().align(Align::Center).max_w(360.0)))
        .children(action.map(|action| row().pt(6.0).child(action)))
}

pub fn mono_block(look: &Look, body: impl Into<String>) -> El {
    text(body.into())
        .font(TextStyle { line_height: 18.4, ..look.text.code })
        .color(look.color.ink)
        .wrap()
        .wrap_anywhere()
        .selectable(true)
        .w_full()
        .px(13.6)
        .py(12.0)
        .radius(look.radius.control)
        .fill(look.color.code_bg)
        .border(1.0, look.color.rule)
}

pub(super) struct Copied {
    key: String,
    until: f64,
}

pub fn copy_button(look: &'static Look, state: &AppState, key: &str, label: &str, value: impl Into<String>, size: Size) -> El {
    let copied = state.kit_ui.copied.as_ref().is_some_and(|copied| copied.key == key);
    let value = value.into();
    let owned = key.to_owned();
    let button = icon_button(look, key, if copied { &icons::CHECK } else { &icons::COPY }, label).tip(if copied { "Copied" } else { label }).on_press(
        move |state, tx| {
            let until = tx.clock() + COPIED_SECONDS;
            tx.copy(value.clone());
            tx.announce("Copied", LiveRegion::Polite);
            tx.wake_at(until);
            state.kit_ui.copied = Some(Copied { key: owned.clone(), until });
        },
    );
    let button = if copied { button.ink(look.color.ok) } else { button };
    if size == Size::Small { button.small().el() } else { button.el() }.help_open(copied)
}

pub(crate) fn follow(state: &mut AppState, now: f64, _tx: &mut Tx) -> bool {
    let over = state.kit_ui.copied.as_ref().is_some_and(|copied| copied.until <= now);
    if over {
        state.kit_ui.copied = None;
    }
    over
}
