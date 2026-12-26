use std::collections::{HashMap, HashSet};

use rune::{Color, Current, El, TextCase, TextStyle, Tx, col, el, memo, row, text};
use sakuban_core::{RunStatus, Section};

use super::actions::{SECTION_ACTIONS, section_menu};
use super::editor::{EditorPlace, Ground, editor};
use super::rows::section_key;
use crate::incoming::section_badge;
use crate::kit::{self, Linked, Prose, Status, icons};
use crate::shell::shortcut_key;
use crate::state::{AppState, MarginTab};
use crate::store::{self, plural};
use crate::theme::Look;

pub(super) const SIDE: f32 = 56.0;
pub(super) const MORE: &str = "section-more";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Mark {
    Selected,
    Lineage,
    Within,
}

pub(super) fn heading_font(look: &Look, level: u8) -> TextStyle {
    look.text.headings[usize::from(level.clamp(1, 6)) - 1]
}

pub(super) fn heading_ink(look: &Look, level: u8) -> Color {
    if level >= 5 { look.color.ink_2 } else { look.color.ink }
}

pub(super) fn heading_space(level: u8) -> (f32, f32) {
    match level {
        0 | 1 => (17.6, 14.4),
        2 => (33.6, 9.6),
        3 => (25.6, 7.2),
        4 => (20.8, 5.6),
        _ => (17.6, 4.8),
    }
}

pub(super) fn rail(color: Color, hovered: Option<Color>) -> El {
    let rail = el().pin(Some(25.6), Some(0.0), None, Some(0.0)).w(2.0).radius(1.5).fill(color).a11y_hidden();
    match hovered {
        Some(hovered) => rail.group_fill(hovered),
        None => rail,
    }
}

pub(super) fn follow_link(state: &mut AppState, reference: &str, tx: &mut Tx) {
    store::select(state, tx, Some(reference), true);
}

pub(super) fn prose(state: &AppState, draw: &Draw, chapter: &str, source: &str) -> El {
    let written = || {
        kit::markdown(draw.look, "prose", source, Prose::Document)
            .links(|target| Linked::in_spec(&state.spec, chapter, target))
            .on_link(follow_link)
            .pictures(state.pictures())
            .selectable(true)
            .el()
            .selection_group(false)
    };
    if source.contains("![") { col().key("text").w_full().child(written()) } else { memo("text", (draw.revision, draw.look.id), written) }
}

pub(super) struct Draw {
    pub selected: Option<String>,
    pub highlight: Option<sakuban_core::RunScope>,
    pub look: &'static Look,
    pub revision: u64,
    pub marks: HashMap<String, Mark>,
    pub lit: Option<HashSet<String>>,
}

pub(super) fn section_block(state: &AppState, draw: &Draw, section: &Section) -> El {
    let look = draw.look;
    let mark = draw.marks.get(&section.reference).copied();
    let dim = draw.lit.as_ref().is_some_and(|lit| !lit.contains(&section.reference));
    let c = &look.color;
    let selected = mark == Some(Mark::Selected);
    let editing = !state.read_only && state.editing_ref() == Some(&section.reference);
    let rail = match mark {
        _ if editing => rail(c.accent, None).w(3.0).key("rail-editing"),
        Some(Mark::Selected) => rail(c.accent, None).key("rail-selected"),
        Some(Mark::Lineage) => rail(c.accent.alpha(0.42), None).key("rail-lineage"),
        Some(Mark::Within) => rail(c.accent.alpha(0.22), None).key("rail-within"),
        None => rail(Color::TRANSPARENT, Some(c.rule_strong)),
    };
    let content = if editing { editor(state, look, Ground::Page) } else { written(state, draw, section, selected) };
    let faded = |part: El| if dim { part.group_opacity(0.28, 0.6) } else { part };
    let mut surface = faded(col().key("surface").w_full().px(SIDE).py(1.0).child(content));
    if !editing {
        let [pressed, opened] = [(); 2].map(|()| section.reference.clone());
        surface = surface.on_background_press(move |state: &mut AppState, tx: &mut Tx| {
            if state.selected.as_deref() != Some(&pressed) {
                store::select(state, tx, Some(&pressed), false);
            }
        });
        if !state.read_only {
            surface = surface.on_double_press(move |state: &mut AppState, tx: &mut Tx| store::start_editing(state, tx, &opened));
        }
    }
    let block = col().key(section_key(&section.reference)).role("region").w_full().hover_group_pointer().child(faded(rail)).child(surface);
    if selected {
        block.label(section.title.clone()).current(Current::True).focusable(!editing).focus_ring(2.0, -2.0, c.focus).focus_ring_radius(look.radius.card)
    } else {
        block
    }
}

fn written(state: &AppState, draw: &Draw, section: &Section, selected: bool) -> El {
    let look = draw.look;
    let (above, below) = heading_space(section.level);
    let title = memo("title", (draw.revision, look.id), || {
        kit::markdown_line(look, "words", &section.title, heading_font(look, section.level))
            .ink(heading_ink(look, section.level))
            .links(|target| Linked::in_spec(&state.spec, &section.chapter_key, target))
            .on_link(follow_link)
            .selectable(true)
            .el()
            .selection_group(false)
    });
    let heading = col().key("heading").role("heading").level(section.level.into()).grow(1.0).min_w(0.0).pt(above).pb(below).child(title);
    col().w_full().min_w(0.0).child(row().w_full().items_baseline().gap(12.0).child(heading).child(meta(state, look, section, selected))).child(prose(
        state,
        draw,
        &section.chapter_key,
        &section.body,
    ))
}

fn show_runs(state: &mut AppState, tx: &mut Tx, reference: &str) {
    store::select(state, tx, Some(reference), false);
    store::open_margin(state, tx, Some(MarginTab::Runs));
}

fn runs_button(look: &'static Look, reference: &str, count: usize, status: RunStatus) -> El {
    let c = &look.color;
    let (runs, status_word) = (plural(count, "run"), store::run_status_label(status).to_lowercase());
    let shown = reference.to_owned();
    row()
        .key("runs")
        .role("button")
        .label(format!("{runs} · {status_word}"))
        .focusable(true)
        .press_on_return()
        .hover_group()
        .center_y()
        .gap(4.8)
        .px(6.4)
        .py(1.0)
        .radius(look.radius.pill)
        .hover_fill(c.quiet_hover)
        .help(format!("{runs}, {status_word}. Show this section's runs."))
        .on_press(move |state: &mut AppState, tx: &mut Tx| show_runs(state, tx, &shown))
        .child(kit::status_dot(look, status.into()))
        .child(text(format!("{runs} · {status_word}")).color(c.ink_3).group_color(c.ink).a11y_hidden())
}

fn meta(state: &AppState, look: &'static Look, section: &Section, selected: bool) -> El {
    let c = &look.color;
    let small = TextStyle { size: 11.0, line_height: 16.5, ..look.text.small };
    let status = section.status.map(|status| {
        row()
            .gap(6.0)
            .center_y()
            .help(format!("Status: {}", status.as_str()))
            .child(kit::status_dot(look, Status::from(status)))
            .child(text(status.as_str()).font(TextStyle { weight: 600.0, ..look.text.tiny }.tracking(0.5)).text_case(TextCase::Uppercase).color(c.ink_3))
    });
    let runs = state.run_dots().get(&section.reference).and_then(|dots| Some(runs_button(look, &section.reference, dots.count, dots.status?)));
    let meta = row()
        .center_y()
        .gap(8.0)
        .font(small)
        .color(c.ink_3)
        .children(section_badge(state, look, &section.reference, EditorPlace::Page))
        .children(status)
        .children(runs);
    if selected && !state.read_only { meta.child(key_strip(state.capabilities.agents, look)).child(buttons(state, look, section)) } else { meta }
}

fn key_strip(agents: bool, look: &'static Look) -> El {
    let named = |id: &str, name: &str| {
        let key = shortcut_key(id);
        let key = if key.len() == 1 { key.to_uppercase() } else { key };
        row().gap(4.0).center_y().child(kit::key_hint(look, &[&key])).child(text(name.to_owned()).font(look.text.tiny).color(look.color.ink_3))
    };
    row().key("keys").gap(10.4).center_y().a11y_hidden().child(named("edit", "Edit")).children(agents.then(|| named("run", "Run"))).child(named("more", "More"))
}

fn buttons(state: &AppState, look: &'static Look, section: &Section) -> El {
    let [ran, edited] = [(); 2].map(|()| section.reference.clone());
    let more =
        kit::icon_button(look, MORE, &icons::ELLIPSIS, "More actions").small().shortcut(shortcut_key("more")).lit(state.popup_open(SECTION_ACTIONS)).el();
    row()
        .gap(1.0)
        .children(state.capabilities.agents.then(|| {
            kit::icon_button(look, "section-run", &icons::PLAY, "Run this section")
                .small()
                .tip("Run this section (R)")
                .shortcut(shortcut_key("run"))
                .on_press(move |state, tx| show_runs(state, tx, &ran))
                .el()
        }))
        .child(
            kit::icon_button(look, "section-edit", &icons::PENCIL, "Edit this section")
                .small()
                .tip("Edit (Enter)")
                .shortcut(shortcut_key("edit"))
                .on_press(move |state, tx| store::start_editing(state, tx, &edited))
                .el(),
        )
        .child(kit::menu(look, state, SECTION_ACTIONS, more, kit::Align::End, section_menu(look, section)))
}
