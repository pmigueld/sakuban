use rune::{Curve, El, ScrollSpec, Tx, col, el, icon, row};
use rune_kit::{ScrollBarStyle, SplitPane};

use super::{icons, label};
use crate::state::AppState;
use crate::theme::Look;

pub fn separator(look: &Look) -> El {
    el().w_full().h(1.0).fill(look.color.rule).a11y_hidden()
}

pub fn card(look: &Look) -> El {
    col().w_full().min_w(0.0).radius(look.radius.card).fill(look.color.card).border(1.0, look.color.card_border)
}

pub fn collapsible(look: &'static Look, state: &AppState, key: &str, title: &str, open_by_default: bool, actions: Vec<El>, body: impl FnOnce() -> El) -> El {
    let c = &look.color;
    let open = state.is_unfolded(key, open_by_default);
    let owned = key.to_owned();
    let content = format!("{key}-content");
    let heading = row()
        .key(format!("{key}-toggle"))
        .role("button")
        .label(title)
        .expanded(open)
        .focusable(true)
        .center_y()
        .gap(5.6)
        .min_h(26.0)
        .grow(1.0)
        .hover_group()
        .on_press(move |state: &mut AppState, _: &mut Tx| state.set_unfolded(&owned, !open))
        .child(
            icon(&icons::CHEVRON_RIGHT, 13.0)
                .color(c.ink_3)
                .group_color(c.ink_2)
                .rotate(if open { std::f32::consts::FRAC_PI_2 } else { 0.0 })
                .rotate_motion(Curve::ease_in_out(0.15))
                .a11y_hidden(),
        )
        .child(label(look, title).group_color(c.ink_2).a11y_hidden());
    col()
        .key(key)
        .w_full()
        .min_w(0.0)
        .child(row().w_full().center_y().gap(4.0).child(heading).children(actions))
        .children(open.then(|| col().key(content).w_full().min_w(0.0).child(body())))
}

pub fn scroll_area(look: &'static Look, key: &str, content: El) -> El {
    let viewport = col().key(key).w_full().grow(1.0).min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(content);
    let style = ScrollBarStyle::from_kit(&look.kit);
    col().w_full().grow(1.0).shrink().min_h(0.0).child(style.fill_viewport(viewport)).child(rune_kit::scroll_bar(&look.kit, key, &format!("{key}-bar"), el()))
}

pub struct Split<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub ratio: f32,
    pub least: (f32, f32),
}

pub fn split(look: &'static Look, split: Split, first: El, second: El, on_change: impl Fn(&mut AppState, f32, &mut Tx) + 'static) -> El {
    SplitPane::horizontal(split.ratio, first, second)
        .key(split.key)
        .label(split.label)
        .min_sizes(split.least.0, split.least.1)
        .step(16.0, 64.0)
        .tab_stop(true)
        .divider_color(look.color.rule)
        .hover_color(look.color.rule_strong)
        .active_color(look.color.accent)
        .on_change_tx(on_change)
        .build(&look.kit)
}
