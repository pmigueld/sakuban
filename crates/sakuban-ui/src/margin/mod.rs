mod detail;
mod facts;
mod history;
mod launch;
mod list;
mod log;
mod long;
mod proposals;
pub use detail::{Work, WorkEvent};
pub use launch::{Launch, LaunchEvent};
pub use log::{Line, merge_log};
pub use long::pieces;
pub use proposals::{Effect as ReviewEffect, Event as ReviewEvent, Offer, Phase as ReviewPhase, Review, Reviews, Source, refresh as refresh_reviews};

use crate::{
    kit::{self, Size, choice},
    state::{AppState, MarginTab, View},
    store,
    theme::Look,
};
use rune::{Cx, El, ScrollSpec, TextStyle, Tx, WakeKey, col, el, row, text};
use sakuban_core::{ContextRole::*, ResolvedLink, RunScope, Section};
type L = &'static Look;

const VIEWPORT: &str = "margin-Runs";
const TICK: WakeKey = WakeKey::new(0x006d_6172_6769_6e00);

#[derive(Default)]
pub struct State {
    history: history::History,
    launcher: launch::Launcher,
    detail: detail::Detail,
    pub reviews: Reviews,
    now: i64,
}

pub fn follow(s: &mut AppState, _now: f64, t: &mut Tx) -> bool {
    use MarginTab::*;
    if !s.margin_open || s.view != View::Document {
        return false;
    }
    s.margin_ui.now = t.unix_ms();
    match s.margin_tab {
        Runs if !s.capabilities.agents => {
            s.margin_tab = Context;
            true
        }
        History if !s.capabilities.git => {
            s.margin_tab = Context;
            true
        }
        Runs => launch::follow(s) | detail::follow(s, t),
        History => history::follow(s, t),
        _ => false,
    }
}

fn note(l: L, value: impl Into<String>) -> El {
    text(value.into()).font(l.text.small).color(l.color.ink_3).wrap_anywhere()
}
fn line(value: impl Into<String>) -> El {
    text(value.into()).grow(1.).shrink().truncate()
}
fn key_of(path: &str) -> String {
    path.replace('%', "%25").replace('/', "%2F")
}
fn boxed(l: L, inner: El) -> El {
    col().w_full().px(10.).py(8.).gap(8.).radius(l.radius.control).border(1., l.color.rule).fill(l.color.code_bg).child(inner)
}
fn words(l: L, key: &str, source: &str) -> El {
    kit::markdown_line(l, key, source, TextStyle { size: 12.5, line_height: 18., ..l.text.ui }).ink(l.color.ink_2).el().w_full()
}
fn wikilink(l: L, key: &str, title: &str) -> El {
    let c = &l.color;
    text(title.to_owned())
        .font(TextStyle { weight: 500., ..l.text.ui })
        .color(c.accent_ink)
        .spans([rune::Span::new(0, title.len()).underline(c.accent.alpha(0.4))])
        .truncate()
        .key(key.to_owned())
        .role("link")
        .label(title.to_owned())
        .focusable(true)
}
fn scrolled(l: L, key: &str, stick_bottom: bool, content: El) -> El {
    let viewport = col().key(key.to_owned()).w_full().grow(1.).min_h(0.).scroll(ScrollSpec { stick_bottom }).child(content);
    let style = rune_kit::ScrollBarStyle::from_kit(&l.kit);
    col().w_full().grow(1.).shrink().min_h(0.).child(style.fill_viewport(viewport)).child(rune_kit::scroll_bar(&l.kit, key, &format!("{key}-bar"), el()))
}
fn stack() -> El {
    col().w_full().gap(12.).padding(12.)
}
fn pair() -> El {
    row().w_full().center_y().gap(6.)
}
fn code(l: L, value: impl Into<String>) -> El {
    text(value.into()).font(l.text.code_small).color(l.color.ink_3).truncate()
}

pub fn view(s: &AppState, cx: &mut Cx<AppState>) -> El {
    use MarginTab::*;
    let l = s.look(cx);
    let sec = s.selected.as_deref().and_then(|r| s.spec.section(r));
    let run = s.open_run.as_ref().and_then(|id| s.runs.iter().find(|r| &r.id == id)).filter(|_| s.margin_tab == Runs);
    let heading = if let Some(r) = run.filter(|r| Some(&r.section_ref) != s.selected.as_ref()) {
        Some((
            &r.section_title,
            format!("{}{}", r.section_ref, if s.spec.section(&r.section_ref).is_none() { " · no longer in the specification" } else { "" }),
        ))
    } else {
        sec.map(|x| (&x.title, x.reference.clone()))
    };
    let title = match heading {
        Some((name, id)) => col().gap(3.).child(text(name.clone()).font(l.text.card_title).truncate()).child(code(l, id)),
        None => note(l, "No section selected"),
    };
    let mut tabs = vec![];
    if s.capabilities.agents {
        tabs.push(choice(Runs, "Runs"))
    }
    tabs.push(choice(Context, "Context"));
    if s.capabilities.git {
        tabs.push(choice(History, "History"))
    }
    tabs.push(choice(Links, "Links"));
    let body = match (s.margin_tab, sec) {
        (Context, Some(x)) => context(l, s, x),
        (Links, Some(x)) => links(l, s, x),
        (History, Some(x)) => history::body(l, s, x),
        (Runs, _) if run.is_some() => detail::body(l, s, run.unwrap()),
        (Runs, Some(x)) => list::body(l, s, x),
        _ => stack().child(note(
            l,
            if s.capabilities.agents {
                "Select a section in the document to see its runs, the context a model would be given, its history and its links."
            } else {
                "Select a section in the document to see its context and its links."
            },
        )),
    };
    col()
        .key("margin")
        .role("complementary")
        .label("Margin")
        .w_full()
        .grow(1.)
        .min_h(0.)
        .child(pair().min_h(59.).px(12.).child(title.grow(1.).shrink()).child(
            kit::icon_button(l, "margin-close", &kit::icons::X, "Close the margin").small().tip("Close the margin ( ] )").on_press(store::toggle_margin).el(),
        ))
        .child(kit::tabs(l, "margin-tabs", "About this section", tabs, &s.margin_tab, |s, v, t| store::set_margin_tab(s, t, v)))
        .child(scrolled(l, &format!("margin-{:?}", s.margin_tab), run.is_some_and(|r| r.is_active()) && s.margin_ui.detail.follows_the_end(), body))
}
fn scope(l: L, s: &AppState) -> El {
    kit::segmented(
        l,
        "margin-scope",
        "Scope",
        vec![choice(RunScope::Slice, "Slice"), choice(RunScope::Chain, "Chain")],
        Some(&s.scope),
        Size::Small,
        |s, v, t| store::set_scope(s, t, v),
    )
}
fn jump(l: L, key: String, title: String, id: String, detail: String) -> El {
    pair()
        .key(key)
        .role("button")
        .label(title.clone())
        .help(id.clone())
        .focusable(true)
        .px(6.)
        .py(5.)
        .radius(l.radius.control)
        .hover_fill(l.color.quiet_hover)
        .on_press(move |s: &mut AppState, t: &mut Tx| store::select(s, t, Some(&id), true))
        .child(line(title))
        .child(code(l, detail))
}
fn context(l: L, s: &AppState, x: &Section) -> El {
    let Some(c) = s.context_of(&x.reference, s.scope) else { return col() };
    let mut card = kit::card(l).padding(12.).gap(6.).child(
        pair()
            .child(
                line(format!("≈{} tokens · {} characters", store::format_tokens(Some(c.tokens_estimate as u64)), store::format_exact(Some(c.chars as u64))))
                    .font(l.text.small),
            )
            .child(code(l, sakuban_core::short_revision(&c.revision)).help("Revision: names the specification text in this context")),
    );
    for (roles, name, hint) in [
        (&[Pinned][..], "Pinned", "Sent with every run."),
        (&[Preamble, Lineage], "Lineage", "Everything above this section, from the top down."),
        (&[Reference], "References", "What this section links to."),
        (&[Target], "Target", "What the model is asked to build."),
    ] {
        let mut parts = c.parts.iter().enumerate().filter(|(_, p)| roles.contains(&p.role)).peekable();
        if parts.peek().is_none() {
            continue;
        }
        card = card.child(kit::label(l, name).help(hint));
        for (i, p) in parts {
            let title = format!("{}{}", p.title, if p.role == Preamble { " (chapter opening)" } else { "" });
            let target = s.spec.section(&p.reference).or_else(|| s.spec.chapter(&p.reference)?.sections.first());
            let detail = format!("{} ch", store::format_exact(Some(p.chars as u64)));
            card = card.child(match target {
                Some(y) => jump(l, format!("margin-part-{i}"), title, y.reference.clone(), detail),
                None => pair().child(line(title)).child(code(l, detail)),
            });
        }
    }
    stack()
        .child(pair().child(scope(l, s)).child(col().grow(1.)).child(kit::switch(
            l,
            "margin-highlight",
            "Show in document",
            s.context_highlight,
            false,
            |s, _, t| store::toggle_context_highlight(s, t),
        )))
        .child(card)
        .child(pair().child(kit::label(l, "Full text").grow(1.)).child(kit::copy_button(l, s, "margin-copy", "Copy the context", c.text.clone(), Size::Small)))
        .child(long::mono(l, "margin-text", c.text.as_str()))
}
fn links(l: L, s: &AppState, x: &Section) -> El {
    let mut out = stack().child(kit::label(l, "Links from this section"));
    if x.links.is_empty() {
        out = out.child(note(l, "None. Type [[ while editing to link to another section. Linked sections are sent as context when this one is run."))
    }
    for (i, a) in x.links.iter().enumerate() {
        let key = format!("margin-out-{i}");
        match s.spec.resolve_link(&x.chapter_key, a) {
            ResolvedLink::Section { reference, chapter_key, .. } => {
                if let Some(y) = s.spec.section(&reference) {
                    out = out.child(jump(l, key, y.title.clone(), reference, chapter_key))
                }
            }
            ResolvedLink::Chapter { chapter_key } => {
                if let Some(y) = s.spec.chapter(&chapter_key).and_then(|c| c.sections.first()) {
                    out = out.child(jump(l, key, y.title.clone(), y.reference.clone(), "whole chapter".into()))
                }
            }
            other => {
                let written =
                    format!("[[{}{}]]", a.chapter.as_deref().unwrap_or_default(), a.section_id.as_ref().map(|id| format!("#{id}")).unwrap_or_default());
                out = out.child(pair().color(l.color.bad).child(line(written)).child(text(if matches!(other, ResolvedLink::Ambiguous { .. }) {
                    "ambiguous"
                } else {
                    "not found"
                })));
            }
        }
    }
    out = out.child(kit::label(l, "Sections linking here"));
    let incoming = s.backlinks.get(&x.reference).map_or(&[][..], Vec::as_slice);
    if incoming.is_empty() {
        out = out.child(note(l, "Nothing links to this section."))
    }
    for (i, id) in incoming.iter().enumerate() {
        if let Some(y) = s.spec.section(id) {
            out = out.child(jump(l, format!("margin-in-{i}"), y.title.clone(), id.clone(), y.chapter_key.clone()))
        }
    }
    out
}
