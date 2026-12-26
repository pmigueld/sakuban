use super::*;
use crate::incoming;
use crate::state::RunRecord;
use sakuban_core::{Continuation, Run, RunMode, RunVerdict, TokenCounts};
pub(super) fn tokens(l: L, u: &TokenCounts) -> El {
    crate::runs::token_line(l, u)
}
fn item(l: L, s: &AppState, r: &Run, i: usize, cover: bool) -> El {
    let c = &l.color;
    let now = s.margin_ui.now;
    let id = r.id.clone();
    let open = id.clone();
    let name = store::run_label(r);
    let ticked = s.compare_ids.contains(&id);
    let mut meta = row()
        .w_full()
        .flex_wrap()
        .gaps(2., 8.)
        .child(note(l, format!("{:?}", r.scope)))
        .child(note(l, store::format_duration(store::run_duration_ms(r, now))))
        .child(note(l, store::format_ago(Some(&r.created_at), now)));
    if r.parent_run_id.is_some() {
        meta = meta.child(note(l, if r.continuation == Some(Continuation::Resume) { "resumed" } else { "continuation" }));
    }
    meta = meta.children(crate::runs::check_word(l, r));
    if cover {
        meta = meta.child(note(l, format!("from {}", s.spec.section(&r.section_ref).map_or(&r.section_title, |x| &x.title))));
    }
    let mut more = Vec::new();
    if let Some(o) = &r.outcome {
        more.push(
            row()
                .gap(5.)
                .child(crate::runs::lines_changed(l, l.text.code_small, o.added, o.removed))
                .child(note(l, format!("in {}", store::plural(o.files.len(), "file")))),
        );
        if !o.spec_files.is_empty() {
            more.push(note(l, "proposes spec changes"));
        }
    }
    if r.usage.counts.cost_usd.is_some() {
        more.push(code(l, crate::runs::cost_label(r)));
    }
    if !r.is_active() && s.staleness(r) == store::Staleness::Stale {
        more.push(note(l, "spec changed since").color(c.warn));
    }
    match r.verdict {
        Some(RunVerdict::Adopted) => more.push(note(l, "adopted").color(c.ok)),
        Some(RunVerdict::Rejected) => more.push(note(l, "rejected")),
        None => {}
    }
    let info = col()
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(4.)
        .key(format!("margin-run-{i}"))
        .role("button")
        .focusable(true)
        .on_press(move |s: &mut AppState, t: &mut Tx| store::open_run(s, t, Some(&open)))
        .child(pair().child(line(&name).font(l.text.ui_strong)).child(crate::runs::run_status(l, r)))
        .child(meta)
        .child(tokens(l, &r.usage.counts))
        .children((!more.is_empty()).then(|| row().w_full().flex_wrap().center_y().gaps(4., 8.).children(more)));
    let tick =
        kit::checkbox(l, format!("margin-check-{i}"), "", ticked, false, move |s, _, t| store::toggle_compare(s, t, &id)).label(format!("Compare {name}"));
    let card = kit::card(l).key(format!("margin-card-{i}")).padding(10.).child(row().w_full().items_start().gap(4.).child(tick.pt(3.)).child(info));
    if ticked { card.border(2., c.accent) } else { card.hover_border(c.rule_strong) }
}

pub(super) fn body(l: L, s: &AppState, x: &Section) -> El {
    let start = if s.run_mode != RunMode::Execute {
        boxed(l, note(l, "Agents run from the Sakuban desktop app. This copy shows runs but does not start them."))
    } else if s.read_only {
        boxed(l, note(l, "Reading mode is on, so nothing can be started or changed. Turn it off in the header to run this section."))
    } else {
        launch::body(l, s, x)
    };
    let mut out = stack().children(incoming::incoming_section(s, l, &x.reference)).child(start.key("runs-start"));
    let mut runs = store::section_runs(&s.runs, &x.reference);
    runs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    if let RunRecord::Unread(reason) = &s.run_record {
        out = out.child(boxed(l, note(l, format!("The record of runs could not be read: {reason} It is read again when the server answers."))).role("alert"))
    }
    let working = runs.iter().filter(|r| r.is_active()).count();
    if working > 0 {
        let (start, whose) = if working == 1 {
            ("The run on this section works from the version it started with.".into(), "its")
        } else {
            (format!("{working} runs on this section work from the version they started with."), "their")
        };
        out = out.child(boxed(
            l,
            note(
                l,
                format!(
                    "{start} Edits you make now are kept: when {whose} changes come back, they are merged with yours, and only lines you both changed ask you to choose."
                ),
            ),
        ));
    }
    let (direct, above): (Vec<_>, Vec<_>) = runs.into_iter().partition(|r| r.section_ref == x.reference);
    let n = direct.len();
    if n > 0 || !matches!(s.run_record, RunRecord::Unread(_)) {
        let mut head = pair().child(kit::label(l, if n == 0 { "No runs yet".into() } else { store::plural(n, "run") }).grow(1.));
        if s.compare_ids.len() >= 2 {
            head = head.child(
                kit::button(l, "margin-compare", format!("Compare {}", s.compare_ids.len()))
                    .icon(&kit::icons::COLUMNS_3)
                    .small()
                    .on_press(|s, t| store::set_view(s, t, View::Compare))
                    .el(),
            )
        }
        out = out.child(head);
        if n == 0 {
            out = out.child(note(
                l,
                "Nothing has been run against this section. Each run gets its own branch and worktree, and its tokens, log and changes are kept here.",
            ))
        }
        for (i, r) in direct.iter().enumerate() {
            out = out.child(item(l, s, r, i, false))
        }
        if n > 1 {
            out = out.child(pair().child(note(l, format!("All {n} runs:"))).child(tokens(l, &store::sum_tokens(&direct))))
        }
    }
    if !above.is_empty() {
        out = out.child(kit::label(l, "Covered by chains above"))
    }
    for (i, r) in above.iter().enumerate() {
        out = out.child(item(l, s, r, n + i, true))
    }
    out
}
