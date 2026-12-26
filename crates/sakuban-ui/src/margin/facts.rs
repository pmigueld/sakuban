use super::*;
use rune::TextStyle;
use sakuban_core::{Continuation, Run, RunIsolation, ScriptResult};
use std::sync::Arc;

fn mono(l: L, value: impl Into<String>) -> El {
    text(value.into()).font(TextStyle { size: 12., line_height: 18.75, ..l.text.code }).color(l.color.ink).selectable(true).grow(1.).shrink().min_w(0.)
}

fn copied(l: L, s: &AppState, key: &str, label: &str, shown: El, value: &str) -> El {
    row().w_full().items_start().gap(4.).child(shown).child(kit::copy_button(l, s, &format!("detail-copy-{key}"), label, value, Size::Small))
}

fn script(l: L, s: &AppState, id: &str, label: &str, a: &ScriptResult) -> El {
    let c = &l.color;
    let (word, ink) = match (&a.finished_at, a.passed) {
        (None, _) => ("Running…".into(), c.ink_3),
        (_, true) => ("Passed".into(), c.ok),
        _ => {
            let ending = a.exit_code.map(|code| format!("exit {code}")).or_else(|| a.signal.clone());
            (format!("Failed ({})", ending.as_deref().unwrap_or("no exit code")), c.bad)
        }
    };
    let fold = format!("detail-{}-{label}", key_of(id));
    let open = s.is_unfolded(&fold, false);
    let output = if a.output_tail.is_empty() { "The command printed nothing." } else { &a.output_tail };
    let took = store::format_duration(store::script_duration_ms(a, s.margin_ui.now));
    let body = col()
        .w_full()
        .gap(4.)
        .child(
            pair()
                .flex_wrap()
                .child(kit::value(l, word).color(ink))
                .child(code(l, took))
                .children(a.error.as_ref().map(|error| kit::value(l, error).color(c.bad))),
        )
        .child(code(l, a.command.join(" ")).wrap().wrap_anywhere().color(c.ink_2))
        .child(
            row().child(
                kit::button(l, format!("detail-output-{label}"), "Show output")
                    .small()
                    .quiet()
                    .on_press(move |s, _| s.set_unfolded(&fold, !open))
                    .el()
                    .expanded(open),
            ),
        )
        .children(open.then(|| long::mono(l, &format!("detail-output-{label}-text"), output)));
    kit::labelled_row(l, label, body)
}

pub(super) fn body(l: L, s: &AppState, r: &Run) -> El {
    let c = &l.color;
    let mut out = col().w_full();
    let title = s.spec.section(&r.section_ref).map_or(&r.section_title, |x| &x.title);
    out = out.child(kit::labelled_row(l, "Section", kit::value(l, title)));
    let drift = crate::runs::run_drift(&s.spec, r);
    let fresh = drift.kind == store::Staleness::Current;
    out = out.child(kit::labelled_row(
        l,
        "Revision",
        col().w_full().child(mono(l, sakuban_core::short_revision(&r.revision))).child(note(l, drift.text).color(if fresh { c.ink_3 } else { c.warn })),
    ));
    let commit = r.start_commit.as_deref().map_or("—", |v| &v[..v.floor_char_boundary(7)]);
    out = out.child(kit::labelled_row(l, "Started from", mono(l, format!("{} @ {commit}", r.start_branch.as_deref().unwrap_or("detached"))).truncate()));
    if let Some(v) = &r.branch {
        out = out.child(kit::labelled_row(l, "Branch", copied(l, s, "branch", "Copy the branch name", mono(l, v).truncate().help(v.clone()), v)));
    }
    if let Some(v) = &r.worktree_path {
        let shown = mono(l, v).truncate_head().help(v.clone());
        out = out.child(kit::labelled_row(
            l,
            "Worktree",
            if r.worktree_removed {
                shown.color(c.ink_3).strike(0, v.len(), None).label(format!("{v}, removed"))
            } else {
                copied(l, s, "worktree", "Copy the worktree path", shown, v)
            },
        ));
    }
    let mode = store::run_isolation_mode(r.isolation.as_ref());
    let word = kit::value(l, store::isolation_word(mode)).help(store::isolation_explained(mode));
    out = out.child(kit::labelled_row(
        l,
        "Isolation",
        match (&r.isolation, store::run_isolation_name(r.isolation.as_ref())) {
            (Some(place), Some(name)) => {
                let (label, hint) = match place {
                    RunIsolation::Container { image, .. } => ("Copy the volume name", format!("Docker volume, image {image}")),
                    RunIsolation::Sandbox { .. } => ("Copy the sandbox name", "Docker Sandbox".into()),
                };
                col().w_full().child(word).child(copied(l, s, "isolation", label, mono(l, name).truncate().help(hint), name))
            }
            _ => word,
        },
    ));
    if let Some(parent) = r.parent_run_id.as_ref().and_then(|id| s.runs.iter().find(|p| &p.id == id)) {
        let id = parent.id.clone();
        let label = if r.continuation == Some(Continuation::Resume) { "Resumes" } else { "Continues" };
        let name = format!("{}, {}", store::run_label(parent), store::format_date_time(Some(&parent.created_at)));
        out = out.child(kit::labelled_row(
            l,
            label,
            wikilink(l, "detail-parent", &name).on_press(move |s: &mut AppState, t: &mut Tx| store::open_run(s, t, Some(&id))),
        ));
    }
    if !r.command.is_empty() {
        let command = r.command.join(" ");
        let fold = format!("detail-{}-command", key_of(&r.id));
        let whole = s.is_unfolded(&fold, false);
        let shown = mono(l, &command).selectable(false).color(c.ink_2);
        let shown = if whole { shown.wrap().wrap_anywhere() } else { shown.truncate_head() }
            .key("detail-command")
            .role("button")
            .label(&command)
            .expanded(whole)
            .focusable(true)
            .help(if whole { "Show one line" } else { "Show the whole command" })
            .on_press(move |s: &mut AppState, _: &mut Tx| s.set_unfolded(&fold, !whole));
        out = out.child(kit::labelled_row(l, "Command", copied(l, s, "command", "Copy the command", shown, &command)));
    }
    for (label, a) in [("Setup", &r.setup), ("Check", &r.check)] {
        out = out.children(a.as_ref().map(|a| script(l, s, &r.id, label, a)));
    }
    out
}

pub(super) fn ticking(r: &Arc<Run>) -> bool {
    r.is_active() || [&r.setup, &r.check].into_iter().flatten().any(|a| a.finished_at.is_none())
}
