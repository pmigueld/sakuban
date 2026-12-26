use super::*;
use crate::state::RunRecord;
use sakuban_core::{Run, RunMode, TokenCounts};
pub(super) fn tokens(l: L, u: &TokenCounts) -> El {
    let f = store::format_tokens;
    code(l, format!("{} in   {} out   {} read   {} write", f(u.input_tokens), f(u.output_tokens), f(u.cache_read_tokens), f(u.cache_write_tokens)))
}
fn item(l: L, s: &AppState, r: &Run, i: usize, cover: bool) -> El {
    let now = s.margin_ui.now;
    let id = r.id.clone();
    let open = id.clone();
    let name = store::run_label(r);
    let mut meta = format!("{:?} · {} · {}", r.scope, store::format_duration(store::run_duration_ms(r, now)), store::format_ago(Some(&r.created_at), now));
    if cover {
        meta.push_str(&format!(" · from {}", s.spec.section(&r.section_ref).map_or(&r.section_title, |x| &x.title)))
    }
    let mut info = col()
        .grow(1.)
        .shrink()
        .gap(4.)
        .key(format!("margin-run-{i}"))
        .role("button")
        .label(&name)
        .focusable(true)
        .on_press(move |s: &mut AppState, t: &mut Tx| store::open_run(s, t, Some(&open)))
        .child(pair().child(line(&name).font(l.text.ui_strong)).child(note(l, store::ending_label(r).unwrap_or_else(|| store::run_status_label(r.status)))))
        .child(note(l, meta))
        .child(tokens(l, &r.usage.counts));
    let mut details = vec![];
    if let Some(o) = &r.outcome {
        details.push(format!("+{} −{} in {}", o.added, o.removed, store::plural(o.files.len(), "file")));
        if !o.spec_files.is_empty() {
            details.push("proposes spec changes".into())
        }
    }
    if r.usage.counts.cost_usd.is_some() {
        details.push(store::format_cost(r.usage.counts.cost_usd))
    }
    if !r.is_active() && s.staleness(r) == store::Staleness::Stale {
        details.push("spec changed since".into())
    }
    if let Some(v) = r.verdict {
        details.push(format!("{v:?}").to_lowercase())
    }
    if !details.is_empty() {
        info = info.child(note(l, details.join(" · ")))
    }
    kit::card(l).padding(9.).child(
        row()
            .w_full()
            .gap(4.)
            .child(
                kit::checkbox(l, format!("margin-check-{i}"), "", s.compare_ids.contains(&id), false, move |s, _, t| store::toggle_compare(s, t, &id))
                    .label(format!("Compare {name}")),
            )
            .child(info),
    )
}
pub(super) fn body(l: L, s: &AppState, x: &Section) -> El {
    let mut out = stack().child(if s.run_mode != RunMode::Execute {
        note(l, "Agents run from the Sakuban desktop app. This copy shows runs but does not start them.")
    } else if s.read_only {
        note(l, "Reading mode is on, so nothing can be started or changed. Turn it off in the header to run this section.")
    } else {
        launch::body(l, s, x)
    });
    let mut runs = store::section_runs(&s.runs, &x.reference);
    runs.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    if let RunRecord::Unread(reason) = &s.run_record {
        out = out.child(note(l, format!("The record of runs could not be read: {reason} It is read again when the server answers.")).role("alert"))
    }
    let working = runs.iter().filter(|r| r.is_active()).count();
    if working > 0 {
        let start = if working == 1 {
            "The run on this section works from the version it started with.".into()
        } else {
            format!("{working} runs on this section work from the version they started with.")
        };
        out = out.child(note(
            l,
            format!(
                "{start} Edits you make now are kept: when changes come back, they are merged with yours, and only lines you both changed ask you to choose."
            ),
        ))
    }
    let (direct, above): (Vec<_>, Vec<_>) = runs.into_iter().partition(|r| r.section_ref == x.reference);
    let n = direct.len();
    if n > 0 || !matches!(s.run_record, RunRecord::Unread(_)) {
        let mut head = pair().child(kit::label(l, if n == 0 { "No runs yet".into() } else { store::plural(n, "run") }).grow(1.));
        if s.compare_ids.len() >= 2 {
            head = head.child(
                kit::button(l, "margin-compare", format!("Compare {}", s.compare_ids.len())).small().on_press(|s, t| store::set_view(s, t, View::Compare)).el(),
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
