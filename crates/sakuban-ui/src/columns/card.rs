use std::rc::Rc;

use rune::{Color, Current, Cursor, Drag, El, Side, Tx, col, icon, memo, row, text};
use sakuban_core::{CardLight, Placement, Section};

use super::gesture::{Aim, Grip};
use super::rows::{Lane, Row, RowKind, card_key};
use super::scene::Scene;
use super::{choose, moves};
use crate::document::{EditorPlace, SECTION_ACTIONS, section_menu};
use crate::incoming::{chapter_incoming, section_badge};
use crate::kit::{self, Align, Linked, Prose, icons};
use crate::shell::{shortcut_key, shortcut_keys};
use crate::state::{AppState, MarginTab};
use crate::store::{self, RunBadge, plural};
use crate::theme::{Look, colors::share};

const OPENING_TIP: &str = "The chapter’s opening text, before its first heading. Double-click to edit it in the chapter’s raw text.";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
enum Mark {
    #[default]
    None,
    Dragged,
    Before,
    After,
    Child,
    Refused,
    Parent,
}

pub struct Shown {
    pub look: &'static Look,
    pub scene: Rc<Scene>,
    pub lane: Rc<Lane>,
    pub editor: Option<El>,
}

struct Skin {
    fill: Color,
    hover: Option<Color>,
    ink: Color,
}

fn skin(look: &Look, light: CardLight) -> Skin {
    let c = &look.color;
    match light {
        CardLight::Far => Skin { fill: c.card_far, hover: Some(c.card_near), ink: c.card_ink_far },
        CardLight::Near | CardLight::Lineage => Skin { fill: c.card_near, hover: Some(c.card), ink: c.ink },
        CardLight::Within | CardLight::Selected => Skin { fill: c.card, hover: None, ink: c.ink },
    }
}

fn frame(look: &Look, key: String, skin: &Skin, first: bool, last: bool) -> El {
    let [top, bottom] = [first, last].map(|end| if end { look.radius.card } else { 0.0 });
    let card = col().key(key).role("article").w_full().min_w(0.0).pb(12.8).fill(skin.fill).corners([top, top, bottom, bottom]);
    match skin.hover {
        Some(hover) => card.hover_fill(hover),
        None => card,
    }
}

fn mark(state: &AppState, reference: &str) -> Mark {
    let gesture = &state.columns_ui.gesture;
    if gesture.dragged() == Some(reference) {
        return Mark::Dragged;
    }
    match gesture.aim() {
        Some(Aim { over, placement, preview }) if over == reference => match (preview, placement) {
            (sakuban_core::DropPreview::Allowed { .. }, Placement::Before) => Mark::Before,
            (sakuban_core::DropPreview::Allowed { .. }, Placement::After) => Mark::After,
            (sakuban_core::DropPreview::Allowed { .. }, Placement::Child) => Mark::Child,
            _ => Mark::Refused,
        },
        Some(Aim { preview: sakuban_core::DropPreview::Allowed { parent_ref: Some(parent), .. }, .. }) if parent == reference => Mark::Parent,
        _ => Mark::None,
    }
}

fn marked(look: &Look, card: El, mark: Mark, corners: [f32; 4]) -> El {
    let accent = look.color.accent;
    let around = || col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).corners(corners).border(2.0, accent).inert();
    let bar = |[left, top, right, bottom]: [Option<f32>; 4]| col().pin(left, top, right, bottom).fill(accent).inert();
    let edge = Some(0.0);
    card.children(match mark {
        Mark::None | Mark::Refused => None,
        Mark::Dragged => Some(around().border_dash(6.0, 4.0)),
        Mark::Parent => Some(around()),
        Mark::Before => Some(bar([edge, edge, edge, None]).h(3.0)),
        Mark::After => Some(bar([edge, None, edge, edge]).h(3.0)),
        Mark::Child => Some(bar([None, edge, edge, edge]).w(3.0)),
    })
}

fn go_to(state: &mut AppState, reference: &str, tx: &mut Tx) {
    store::select(state, tx, Some(reference), true);
}

fn prose(state: &AppState, look: &'static Look, scene: &Scene, chapter_key: &str, source: &str, ink: Color, italic: bool) -> Option<El> {
    let spec = scene.spec.clone();
    let chapter_key = chapter_key.to_owned();
    let body = kit::markdown(look, "body", source, Prose::Card).ink(ink);
    let body = if italic { body.italic() } else { body };
    let body = body.links(move |target| Linked::in_spec(&spec, &chapter_key, target)).on_link(go_to).pictures(state.pictures()).selectable(true);
    (!source.trim().is_empty()).then(|| col().w_full().min_w(0.0).pl(20.0).pr(16.8).child(body.el()))
}

fn runs(look: &'static Look, section: &Section, badge: RunBadge, ink: Color) -> El {
    let reference = section.reference.clone();
    let tip = format!("{}. Show them", plural(badge.count, "run"));
    row()
        .key("runs")
        .role("button")
        .label(tip.clone())
        .help(tip)
        .help_side(Side::Bottom)
        .focusable(true)
        .center_y()
        .gap(4.0)
        .px(4.8)
        .radius(look.radius.pill)
        .hover_fill(look.color.quiet_hover)
        .on_press(move |state: &mut AppState, tx: &mut Tx| {
            store::select(state, tx, Some(&reference), true);
            store::open_margin(state, tx, Some(MarginTab::Runs));
        })
        .children(badge.active.then(|| kit::status_dot(look, kit::Status::Running)))
        .child(text(badge.count.to_string()).font(look.text.code_small).color(ink).a11y_hidden())
}

fn actions(state: &AppState, look: &'static Look, section: &Section) -> El {
    let reference = section.reference.clone();
    let run = kit::icon_button(look, "run", &icons::PLAY, "Run this section").small().tip("Run this section (R)").shortcut(shortcut_key("run"));
    let edit = kit::icon_button(look, "edit", &icons::PENCIL, "Edit this section").small().tip("Edit (Enter)").shortcut(shortcut_key("edit"));
    let more =
        kit::icon_button(look, "more", &icons::ELLIPSIS, "More actions").small().lit(state.popup_open(SECTION_ACTIONS)).shortcut(shortcut_key("more")).el();
    row()
        .key("actions")
        .center_y()
        .my(-3.0)
        .mr(-6.0)
        .children(state.capabilities.agents.then(|| run.on_press(|state, tx| store::open_margin(state, tx, Some(MarginTab::Runs))).el()))
        .child(edit.on_press(move |state, tx| store::start_editing(state, tx, &reference)).el())
        .child(kit::menu_returning_to(look, state, SECTION_ACTIONS, more, Align::End, section_menu(look, section), Some(card_key(&section.reference))))
}

fn keys(agents: bool, look: &'static Look) -> El {
    let hint = |id: &str, what: &str| {
        row().center_y().gap(4.0).child(kit::key_hint(look, &[&shortcut_key(id)])).child(text(what).font(look.text.tiny).color(look.color.ink_3))
    };
    row()
        .key("keys")
        .w_full()
        .justify_end()
        .gap(10.4)
        .pr(16.8)
        .a11y_hidden()
        .child(hint("edit", "Edit"))
        .children(agents.then(|| hint("run", "Run")))
        .child(hint("more", "More"))
}

fn add(look: &'static Look, key: &str, name: &str, tip: &str, side: Side, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> El {
    let c = &look.color;
    let button = row()
        .key(key)
        .role("button")
        .label(name)
        .help(tip)
        .help_side(side)
        .focusable(true)
        .center()
        .size(20.0, 20.0)
        .radius(look.radius.pill)
        .fill(c.primary)
        .hover_fill(c.primary_hover)
        .hover_scale(1.15)
        .press_scale(0.94)
        .box_shadow(look.shadow.primary[0])
        .on_press(act)
        .child(icon(&icons::PLUS, 12.0).color(c.on_accent).a11y_hidden());
    let above = side == Side::Top;
    let [top, bottom] = [above, !above].map(|here| here.then_some(-10.0));
    row().pin(Some(0.0), top, Some(0.0), bottom).h(20.0).center().child(button)
}

fn head(state: &AppState, shown: &Shown, section: &Section, ink: Color, badge: RunBadge) -> El {
    let look = shown.look;
    let selected = shown.scene.is_selected(&section.reference);
    let movable = !state.read_only;
    let spec = shown.scene.spec.clone();
    let chapter_key = section.chapter_key.clone();
    let title = kit::markdown_line(look, "title", &section.title, look.text.card_title)
        .ink(ink)
        .links(move |target| Linked::in_spec(&spec, &chapter_key, target))
        .on_link(go_to)
        .el();
    let status = section.status.map(|status| {
        let says = format!("Status: {}", status.as_str());
        row().key("status").role("image").label(says.clone()).help(says).child(kit::status_dot(look, status.into()))
    });
    let meta = row()
        .key("meta")
        .center_y()
        .gap(5.6)
        .min_h(20.0)
        .children(section_badge(state, look, &section.reference, EditorPlace::Card))
        .children(status)
        .children((badge.count > 0).then(|| runs(look, section, badge, ink)))
        .children((selected && movable).then(|| actions(state, look, section)));
    let head = row()
        .key("head")
        .role("none")
        .w_full()
        .gap(8.0)
        .pt(11.2)
        .pl(20.0)
        .pr(16.8)
        .child(col().role("heading").grow(1.0).flex_basis(0.0).min_w(0.0).child(title))
        .child(meta);
    if !movable {
        return head;
    }
    let grip = icon(&icons::GRIP_VERTICAL, 13.0).key("grip").color(look.color.ink_3).a11y_hidden().absolute(4.0, 13.6);
    let [chosen, opened, held] = [(); 3].map(|()| section.reference.clone());
    head.child(if selected { grip } else { grip.group_opacity(0.0, 1.0) })
        .cursor(if state.columns_ui.gesture.dragged().is_some() { Cursor::Grabbing } else { Cursor::Grab })
        .on_press(move |state: &mut AppState, tx: &mut Tx| choose(state, tx, &chosen))
        .on_double_press(move |state: &mut AppState, tx: &mut Tx| store::start_editing(state, tx, &opened))
        .on_drag(move |state: &mut AppState, drag: &mut Drag, tx: &mut Tx| moves::dragged(state, drag, tx, |_| Grip::Head { reference: held.clone() }))
}

fn card(state: &AppState, shown: &Shown, section: &Section, light: CardLight, ends: (bool, bool), badge: RunBadge, mark: Mark) -> El {
    state.columns_ui.kept.built_a_card();
    let look = shown.look;
    let skin = skin(look, light);
    let selected = light == CardLight::Selected;
    let (first, last) = ends;
    let mut frame = frame(look, card_key(&section.reference), &skin, first, last)
        .focusable(true)
        .tab_index(-1)
        .no_press_on_return()
        .focus_ring(2.0, -2.0, look.color.focus)
        .hover_group();
    if selected {
        frame = look.shadow.card_selected.into_iter().fold(frame, El::box_shadow).label(section.title.clone()).current(Current::True).cursor(Cursor::Default);
    }
    if let Some(editor) = shown.editor.as_ref().filter(|_| state.editing_ref() == Some(&section.reference)) {
        return frame.pt(11.2).pl(20.0).pr(16.8).child(editor.clone());
    }
    let own_keys = selected && !state.read_only;
    let dragging = state.columns_ui.gesture.dragged().is_some();
    let [chosen, opened, above, below] = [(); 4].map(|()| section.reference.clone());
    frame = frame.on_press(move |state: &mut AppState, tx: &mut Tx| choose(state, tx, &chosen));
    if !state.read_only {
        frame = frame.on_double_press(move |state: &mut AppState, tx: &mut Tx| store::start_editing(state, tx, &opened));
    }
    let frame = frame
        .child(head(state, shown, section, skin.ink, badge))
        .children(own_keys.then(|| keys(state.capabilities.agents, look)))
        .children(prose(state, look, &shown.scene, &section.chapter_key, &section.body, skin.ink, false).map(|body| body.pt(4.8)));
    let frame = if own_keys && !dragging {
        frame
            .child(add(look, "above", "Add a section above", "Add a section above (Cmd/Ctrl + Shift + Enter)", Side::Top, move |state, tx| {
                store::add_section_above(state, tx, &above)
            }))
            .child(add(look, "below", "Add a section below", "Add a section below (Cmd/Ctrl + Enter)", Side::Bottom, move |state, tx| {
                store::add_section(state, tx, &below, false)
            }))
    } else {
        frame
    };
    let [top, bottom] = [first, last].map(|end| if end { look.radius.card } else { 0.0 });
    marked(look, frame, mark, [top, top, bottom, bottom])
}

fn section_card(state: &AppState, shown: &Shown, reference: &str, ends: (bool, bool)) -> El {
    let Some(section) = shown.scene.spec.section(reference) else { return col() };
    let light = shown.scene.light(reference);
    let badge = state.run_badges().get(reference).copied().unwrap_or(RunBadge { count: 0, active: false });
    let mark = mark(state, reference);
    let build = || card(state, shown, section, light, ends, badge, mark);
    if light == CardLight::Selected || state.editing_ref() == Some(reference) || state.incoming.is_some() || section.body.contains("![") {
        return build();
    }
    let dragging = state.columns_ui.gesture.dragged().is_some();
    let version = (shown.scene.revision, light, ends, badge.count, badge.active, (mark, dragging, state.read_only, shown.look.id));
    memo(card_key(reference), version, build)
}

fn preamble(state: &AppState, shown: &Shown, chapter_key: &str, last: bool) -> El {
    let look = shown.look;
    let Some(chapter) = shown.scene.spec.chapter(chapter_key) else { return col() };
    let skin = skin(look, shown.scene.preamble_light(chapter_key));
    let card = frame(look, "preamble".into(), &skin, true, last).pt(11.2).cursor(Cursor::Default);
    let card = card.children(prose(state, look, &shown.scene, chapter_key, &chapter.preamble, skin.ink, true));
    if state.read_only {
        return card.on_press(|_: &mut AppState, tx: &mut Tx| tx.live_only());
    }
    let opened = chapter_key.to_owned();
    card.help(OPENING_TIP)
        .on_press(|_: &mut AppState, tx: &mut Tx| tx.live_only())
        .on_double_press(move |state: &mut AppState, tx: &mut Tx| store::open_raw_chapter(state, tx, Some(&opened)))
}

fn quiet_button(look: &Look, key: &str, name: &str) -> El {
    row()
        .key(key)
        .role("button")
        .label(name)
        .focusable(true)
        .center_y()
        .focus_ring(2.0, -2.0, look.color.focus)
        .hover_fill(look.color.desk_ink.alpha(0.12))
        .child(icon(&icons::PLUS, 12.0).color(look.color.desk_ink).a11y_hidden())
}

fn slot(state: &AppState, look: &'static Look, parent: &str) -> El {
    let c = &look.color;
    let parent = parent.to_owned();
    let font = rune::TextStyle { weight: 400.0, ..look.text.control };
    let slot = quiet_button(look, "slot", "Add a subsection")
        .w_full()
        .min_h(44.0)
        .pl(20.0)
        .pr(16.8)
        .gap(6.4)
        .radius(look.radius.card)
        .border(1.0, share(c.desk_ink, 75.0, c.desk))
        .border_dash(3.0, 3.0)
        .child(text("Add a subsection").font(font).color(c.desk_ink).a11y_hidden())
        .child(row().grow(1.0))
        .child(kit::key_hint(look, &[&shortcut_keys("add-subsection")]).a11y_hidden())
        .on_press(move |state: &mut AppState, tx: &mut Tx| store::add_section(state, tx, &parent, true));
    if state.columns_ui.gesture.dragged().is_some() { slot.opacity(0.0).inert() } else { slot }
}

fn add_first(look: &'static Look, chapter_key: &str) -> El {
    let chapter_key = chapter_key.to_owned();
    let button = quiet_button(look, "add-first", "Add a section")
        .gap(4.0)
        .px(8.0)
        .py(3.0)
        .radius(look.radius.control)
        .child(text("Add a section").font(look.text.small).color(look.color.desk_ink).a11y_hidden())
        .on_press(move |state: &mut AppState, tx: &mut Tx| store::add_first_section(state, tx, &chapter_key));
    row().pl(3.0).child(button)
}

pub fn label(look: &Look, path: impl Into<String>) -> El {
    text(path.into()).font(look.text.code_small).color(look.color.desk_ink).truncate()
}

pub fn place(state: &AppState, shown: &Shown, at: usize) -> El {
    let Some(Row { gap, kind, .. }) = shown.lane.rows.get(at) else { return col() };
    let look = shown.look;
    let place = col().w_full().pt(*gap);
    match kind {
        RowKind::Label { path } => {
            let label = label(look, path).key("label");
            place.child(row().w_full().center_y().gap(6.0).pl(3.0).pb(4.0).child(label).children(chapter_incoming(state, look, path)))
        }
        RowKind::Preamble { chapter_key, last } => place.child(preamble(state, shown, chapter_key, *last)),
        RowKind::AddFirst { chapter_key } => place.child(add_first(look, chapter_key)),
        RowKind::Card { reference, first, last } => {
            let place = place.child(section_card(state, shown, reference, (*first, *last)));
            if shown.scene.is_selected(reference) { place.paint_order(1) } else { place }
        }
        RowKind::Slot { parent } => place.child(slot(state, look, parent)),
    }
}
