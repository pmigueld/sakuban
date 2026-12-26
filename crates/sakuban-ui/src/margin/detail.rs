use super::*;
use crate::runs::{self, DiffOf, FileDiffs};
use sakuban_core::DiffScope;
use sakuban_core::{ProposalFile, Reply, Request, Run, RunEndReason as End, RunEvent, RunMode, RunVerdict};
use store::{Resource, Shown};
#[derive(Default, Copy, Clone, PartialEq)]
enum Tab {
    #[default]
    Summary,
    Changes,
    Proposals,
    Log,
    Context,
}
#[derive(Default, PartialEq)]
enum Operation {
    #[default]
    Idle,
    Bringing,
    Failed,
    Applying,
}
enum Event {
    Bring,
    Apply,
    Answer(bool),
}
impl Operation {
    fn on(&mut self, e: Event) -> bool {
        use Operation::*;
        *self = match (&self, e) {
            (Idle | Failed, Event::Bring) => Bringing,
            (Idle | Failed, Event::Apply) => Applying,
            (Bringing, Event::Answer(false)) => Failed,
            (Bringing | Applying, Event::Answer(_)) => Idle,
            _ => return false,
        };
        true
    }
}
#[derive(Default)]
pub(super) struct Detail {
    id: Option<String>,
    selected_file: Option<DiffOf>,
    diffs: FileDiffs,
    summary: usize,
    older: usize,
    tab: Tab,
    op: Operation,
    context: Resource<String>,
    events: Resource<Vec<RunEvent>>,
    proposals: Resource<Vec<ProposalFile>>,
}
pub(super) fn follow(s: &mut AppState, t: &mut Tx) -> bool {
    let d = &mut s.margin_ui.detail;
    let changed = d.id != s.open_run;
    if changed {
        d.id = s.open_run.clone();
        d.tab = Tab::Summary;
        d.selected_file = None;
        d.summary = 0;
        d.older = 0;
        d.op = Operation::Idle
    }
    let Some(id) = d.id.clone() else { return changed };
    let Some(r) = s.runs.iter().find(|r| r.id == id) else { return changed };
    let rev = format!("{:?}:{}", r.status, s.runs_read);
    let head = r.outcome.as_ref().and_then(|o| o.head_commit.clone()).unwrap_or_default();
    let wanted = d.selected_file.clone().map(|of| (of, head.clone()));
    let tab = d.tab;
    let diff = runs::follow_file_diffs(s, t, |s| &mut s.margin_ui.detail.diffs, wanted);
    diff | match tab {
        Tab::Context => store::follow_resource(
            s,
            t,
            |s| &mut s.margin_ui.detail.context,
            &id,
            "",
            || Request::RunContext { id: id.clone() },
            |r| if let Reply::Context(v) = r { Some(v) } else { None },
        ),
        Tab::Log => store::follow_resource(
            s,
            t,
            |s| &mut s.margin_ui.detail.events,
            &id,
            &rev,
            || Request::RunEvents { id: id.clone() },
            |r| if let Reply::Events(v) = r { Some(v) } else { None },
        ),
        Tab::Proposals => store::follow_resource(
            s,
            t,
            |s| &mut s.margin_ui.detail.proposals,
            &id,
            &head,
            || Request::RunProposals { id: id.clone() },
            |r| if let Reply::Proposals(v) = r { Some(v) } else { None },
        ),
        _ => changed,
    }
}
fn perform(s: &mut AppState, t: &mut Tx, id: &str, event: Event) {
    let op = &mut s.margin_ui.detail.op;
    if !op.on(event) {
        return;
    }
    let run = id.to_owned();
    let then = move |s: &mut AppState, _: &mut Tx, ok| {
        let d = &mut s.margin_ui.detail;
        if d.id.as_ref() == Some(&run) {
            d.op.on(Event::Answer(ok));
        }
    };
    if *op == Operation::Bringing { store::bring_out_again(s, t, id, then) } else { store::apply_run_code(s, t, id, then) }
}
fn action(l: L, r: &Run, key: &str, label: &str, f: impl Fn(&mut AppState, &mut Tx, &str) + 'static) -> kit::Button {
    let id = r.id.clone();
    kit::button(l, format!("detail-{key}"), label).small().on_press(move |s, t| f(s, t, &id))
}
fn actions(l: L, s: &AppState, r: &Run, busy: bool) -> El {
    let mut out = pair().flex_wrap();
    if busy {
        return out.child(action(l, r, "stop", "Stop", store::cancel_run).el());
    }
    let stale = s.staleness(r);
    let bringing = s.margin_ui.detail.op == Operation::Bringing;
    if !bringing && store::can_resume(r, &s.runs, stale) {
        out = out.child(action(l, r, "resume", "Resume", store::resume_run).primary().el())
    }
    if !bringing
        && stale == store::Staleness::Stale
        && r.started_at.is_some()
        && !matches!(r.end_reason, Some(End::SetupFailed | End::SpawnFailed))
        && r.session_id.is_some()
        && r.session_saved != Some(false)
        && !r.worktree_removed
        && !s.runs.iter().any(|c| c.parent_run_id.as_ref() == Some(&r.id))
    {
        out = out.child(action(l, r, "continue", "Continue with spec changes", store::continue_run).primary().el())
    }
    for (key, label, v) in [("adopt", "Adopted", RunVerdict::Adopted), ("reject", "Rejected", RunVerdict::Rejected)] {
        let on = r.verdict == Some(v);
        out = out.child(action(l, r, key, label, move |s, t, id| store::set_verdict(s, t, id, (!on).then_some(v))).pressed(on).el())
    }
    if !r.worktree_removed && r.worktree_path.is_some() {
        out = out.child(
            action(l, r, "remove", "Remove worktree", |s, _, id| {
                let id = id.to_owned();
                s.ask(kit::Question::new(
                    "Remove this run’s worktree?",
                    "The folder is removed. Its branch and record are kept.",
                    "Remove worktree",
                    move |s, t| store::remove_run_worktree(s, t, &id),
                ))
            })
            .el(),
        )
    }
    let message = format!(
        "Its worktree, its branch{} and its record are removed. This cannot be undone.",
        r.branch.as_ref().map(|b| format!(" {b}")).unwrap_or_default()
    );
    out.child(
        action(l, r, "delete", "Delete", move |s, _, id| {
            let id = id.to_owned();
            s.ask(kit::Question::new("Delete this run?", message.clone(), "Delete run", move |s, t| store::delete_run(s, t, &id)).danger())
        })
        .danger()
        .el(),
    )
}
fn facts(l: L, s: &AppState, r: &Run) -> El {
    let mode = store::run_isolation_mode(r.isolation.as_ref());
    let mut out = col().w_full().gap(3.);
    let start =
        format!("{} @ {}", r.start_branch.as_deref().unwrap_or("detached"), r.start_commit.as_deref().unwrap_or("—").chars().take(7).collect::<String>());
    let command = r.command.join(" ");
    for (label, value, copy) in [
        ("Section", Some(r.section_ref.as_str()), false),
        ("Revision", Some(sakuban_core::short_revision(&r.revision)), false),
        ("Started from", Some(start.as_str()), false),
        ("Branch", r.branch.as_deref(), true),
        ("Worktree", r.worktree_path.as_deref(), !r.worktree_removed),
        ("Isolation", Some(store::isolation_word(mode)), false),
        ("Name", store::run_isolation_name(r.isolation.as_ref()), true),
        ("Command", (!command.is_empty()).then_some(command.as_str()), true),
    ] {
        let Some(value) = value else { continue };
        let mut row = pair().child(note(l, label).w(78.)).child(code(l, value).grow(1.).shrink().help(if label == "Isolation" {
            store::isolation_explained(mode)
        } else {
            value
        }));
        if copy {
            row = row.child(kit::copy_button(l, s, &format!("detail-copy-{label}"), &format!("Copy the {}", label.to_lowercase()), value, Size::Small))
        }
        out = out.child(row)
    }
    if let Some(parent) = r.parent_run_id.as_ref().and_then(|id| s.runs.iter().find(|p| &p.id == id)) {
        out =
            out.child(action(l, parent, "parent", &format!("Continues {}", store::run_label(parent)), |s, t, id| store::open_run(s, t, Some(id))).quiet().el())
    }
    for (label, a) in [("Setup", &r.setup), ("Check", &r.check)] {
        if let Some(a) = a {
            let word = if a.finished_at.is_none() {
                "Running…"
            } else if a.passed {
                "Passed"
            } else {
                "Failed"
            };
            let title = format!("{label} · {word} · {}", store::format_duration(store::script_duration_ms(a, s.margin_ui.now)));
            out = out.child(kit::collapsible(l, s, &format!("detail-{}-{label}", r.id.replace('/', "%2F")), &title, false, vec![], || {
                kit::mono_block(l, format!("{}\n{}\n{}", a.command.join(" "), a.error.as_deref().unwrap_or_default(), a.output_tail))
            }))
        }
    }
    out
}
fn log(l: L, s: &AppState, r: &Run) -> El {
    let shown = s.margin_ui.detail.events.shown(&r.id);
    let stored = match shown {
        Shown::Ready(v) | Shown::Refreshing(v) | Shown::Failed { data: Some(v), .. } => v.as_slice(),
        _ => &[],
    };
    let live = s.live_events.get(&r.id).map_or(&[][..], Vec::as_slice);
    let skip = s.margin_ui.detail.older;
    let mut a = stored.iter().rev().peekable();
    let mut b = live.iter().rev().peekable();
    let mut lines = Vec::new();
    let mut previous = None;
    let mut n = 0;
    while a.peek().is_some() || b.peek().is_some() {
        let e = if a.peek().map(|e| e.seq) > b.peek().map(|e| e.seq) { a.next() } else { b.next() }.unwrap();
        if previous == Some(e.seq) {
            continue;
        }
        previous = Some(e.seq);
        if n >= skip {
            lines.push(e)
        }
        n += 1;
        if lines.len() > 64 {
            break;
        }
    }
    if lines.is_empty() && skip == 0 {
        return note(
            l,
            match shown {
                Shown::Loading => "Loading the log…",
                Shown::Failed { error, .. } => error,
                _ if r.is_active() => "Waiting for the agent…",
                _ => "The agent produced no output.",
            },
        );
    }
    let mut out = col().key("detail-log").w_full().h(320.).scroll(rune::ScrollSpec { stick_bottom: r.is_active() });
    let controls = pair()
        .child(kit::button(l, "log-older", "Older").small().disabled(lines.len() <= 64).on_press(move |s, _| s.margin_ui.detail.older = skip + 64).el())
        .child(kit::button(l, "log-newer", "Newer").small().disabled(skip == 0).on_press(move |s, _| s.margin_ui.detail.older = skip.saturating_sub(64)).el());
    for e in lines.into_iter().take(64).rev() {
        let kind = e.tool.clone().unwrap_or_else(|| format!("{:?}", e.kind).to_lowercase());
        out = out.child(
            row().key(format!("event-{}", e.seq)).w_full().gap(4.).child(code(l, kind).w(68.)).child(
                text(e.text.chars().take(4096).collect::<String>())
                    .font(l.text.code_small)
                    .wrap_anywhere()
                    .grow(1.)
                    .shrink()
                    .selectable(true)
                    .help(e.detail.as_deref().unwrap_or_default()),
            ),
        )
    }
    col().w_full().child(controls).child(out)
}
pub(super) fn body(l: L, s: &AppState, r: &Run) -> El {
    let d = &s.margin_ui.detail;
    let busy = r.is_active() || store::check_state(r) == store::CheckState::Running;
    let may = !s.read_only && s.run_mode == RunMode::Execute;
    let mut out = stack()
        .key("detail")
        .gap(8.)
        .child(kit::button(l, "detail-back", "All runs").small().quiet().on_press(|s, t| store::open_run(s, t, None)).el())
        .child(pair().child(line(store::run_label(r)).font(l.text.ui_strong)).child(runs::run_status(l, r)))
        .child(note(
            l,
            format!(
                "{:?} · {} · started {}",
                r.scope,
                store::format_duration(store::run_duration_ms(r, s.margin_ui.now)),
                store::format_date_time(Some(r.started_at.as_ref().unwrap_or(&r.created_at)))
            ),
        ));
    if let Some(err) = r.error.as_deref().or_else(|| store::ending_label(r)) {
        out = out.child(note(l, err).color(l.color.bad))
    }
    if r.end_reason == Some(End::UsageLimit) {
        out = out.child(note(
            l,
            r.resets_at
                .as_deref()
                .map_or_else(|| "The agent did not say when the limit resets.".into(), |v| format!("The limit resets {}.", store::format_date_time(Some(v)))),
        ))
    }
    if may
        && r.end_reason == Some(End::BringOutFailed)
        && r.isolation.is_some()
        && r.agent_ending.is_some()
        && !s.runs.iter().any(|x| x.parent_run_id.as_ref() == Some(&r.id) && (x.is_active() || x.started_at.is_some()))
    {
        out = out.child(
            action(
                l,
                r,
                "bring",
                match d.op {
                    Operation::Failed => "Try bringing it out again",
                    Operation::Bringing => "Bringing the work out…",
                    _ => "Bring the work out again",
                },
                |s, t, id| perform(s, t, id, Event::Bring),
            )
            .disabled(d.op == Operation::Bringing)
            .el(),
        )
    }
    let u = &r.usage;
    let mut usage = kit::card(l).padding(10.).gap(5.).child(runs::token_figures(l, &u.counts)).child(note(
        l,
        format!("{}{} · {} turns", store::format_cost(u.counts.cost_usd), if u.cost_is_estimate { " at list price" } else { "" }, store::format_exact(u.turns)),
    ));
    if u.by_model.len() > 1 {
        for (model, c) in u.by_model.iter() {
            usage = usage.child(note(l, model)).child(list::tokens(l, c))
        }
    }
    out = out.child(usage).child(facts(l, s, r)).child(note(l, runs::run_drift(&s.spec, r).text));
    if may {
        out = out.child(actions(l, s, r, busy))
    }
    let o = r.outcome.as_ref();
    let count = o.map_or(0, |o| o.files.len());
    let mut tabs = vec![choice(Tab::Summary, "Summary"), choice(Tab::Changes, if count == 0 { "Changes".into() } else { format!("Changes {count}") })];
    if o.is_some_and(|o| !o.spec_files.is_empty()) {
        tabs.push(choice(Tab::Proposals, "Proposals"))
    }
    tabs.extend([choice(Tab::Log, "Log"), choice(Tab::Context, "Context")]);
    out = out.child(kit::tabs(l, "detail-tabs", "About this run", tabs, &d.tab, |s, v, _| {
        s.margin_ui.detail.tab = v;
        s.margin_ui.detail.selected_file = None
    }));
    match d.tab {
        Tab::Summary => out.child(match o.and_then(|o| o.summary.as_deref()) {
            Some(v) => summary(l, s, v),
            None => note(l, if r.is_active() { "The run is still working." } else { "The agent left no summary." }),
        }),
        Tab::Context => match d.context.shown(&r.id) {
            Shown::Ready(v) | Shown::Refreshing(v) => {
                out.child(kit::copy_button(l, s, "detail-copy-context", "Copy the context", v, Size::Small)).child(kit::mono_block(l, v))
            }
            Shown::Failed { error, .. } => out.child(note(l, error)),
            _ => out.child(note(l, "Loading…")),
        },
        Tab::Log => out.child(log(l, s, r)),
        Tab::Proposals => out.child(proposals::body(l, s, r, d.proposals.shown(&r.id), may)).child(files(l, s, r, DiffScope::Spec)),
        Tab::Changes => {
            if count == 0 {
                return out.child(note(l, "No files changed."));
            }
            if may && !busy {
                let label = if r.applied_at.is_some() {
                    "Apply again".into()
                } else {
                    format!("Apply to {}", s.git.as_ref().and_then(|g| g.branch.as_deref()).unwrap_or("my checkout"))
                };
                out = out
                    .child(action(l, r, "apply", &label, |s, t, id| perform(s, t, id, Event::Apply)).disabled(d.op == Operation::Applying).el())
                    .child(note(l, "Stages them in your checkout to review. Nothing is committed."))
            }
            out.child(files(l, s, r, DiffScope::Code))
        }
    }
}
fn files(l: L, s: &AppState, r: &Run, scope: DiffScope) -> El {
    let mut out = col().w_full().gap(6.);
    let Some(o) = &r.outcome else { return out };
    for f in if scope == DiffScope::Code { &o.files } else { &o.spec_files } {
        let key = format!("detail-file-{}", f.path.replace('%', "%25").replace('/', "%2F"));
        let of = DiffOf { id: r.id.clone(), path: f.path.clone(), scope, against: None };
        let open = s.margin_ui.detail.selected_file.as_ref() == Some(&of);
        let next = (!open).then(|| of.clone());
        out = out.child(
            pair()
                .key(&key)
                .py(6.)
                .role("button")
                .label(&f.path)
                .focusable(true)
                .expanded(open)
                .on_press(move |s: &mut AppState, _: &mut Tx| s.margin_ui.detail.selected_file = next.clone())
                .child(line(&f.path).help(&f.path))
                .child(runs::lines_changed(l, l.text.small, f.added, f.removed)),
        );
        if open {
            out = out.child(runs::run_file_diff(l, &format!("{key}-diff"), &s.margin_ui.detail.diffs, &of))
        }
    }
    out
}
fn summary(l: L, s: &AppState, v: &str) -> El {
    let at = s.margin_ui.detail.summary.min(v.len());
    let from = v.floor_char_boundary(at);
    let end = v.floor_char_boundary((at + 8192).min(v.len()));
    let mut out = col().w_full().gap(6.);
    if v.len() > 8192 {
        out = out.child(
            pair()
                .child(
                    kit::button(l, "summary-prev", "Previous")
                        .small()
                        .disabled(at == 0)
                        .on_press(move |s, _| s.margin_ui.detail.summary = at.saturating_sub(8192))
                        .el(),
                )
                .child(
                    kit::button(l, "summary-next", "Next").small().disabled(end == v.len()).on_press(move |s, _| s.margin_ui.detail.summary = at + 8192).el(),
                ),
        )
    }
    out.child(kit::markdown(l, "detail-summary", &v[from..end], kit::Prose::Compact).pictures(s.pictures()).el())
}
