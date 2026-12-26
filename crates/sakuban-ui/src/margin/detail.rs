use super::*;
use crate::runs::review::{Offered, Phase, Source, proposal_list};
use crate::runs::{self, DiffOf, FileDiffs};
use rune::{GrowthSpec, TextStyle};
use sakuban_core::{
    DiffScope, FileChange, FileChangeStatus, Leftovers, ProposalFile, Reply, Request, Run, RunEndReason as End, RunIsolation, RunMode, RunVerdict,
    SpecWorkspace,
};
use std::sync::Arc;
use store::{Resource, Shown};

const PAGE: usize = 16 * 1024;

#[derive(Default, Copy, Clone, PartialEq)]
enum Tab {
    #[default]
    Summary,
    Changes,
    Proposals,
    Log,
    Context,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Work {
    #[default]
    Idle,
    BringingOut,
    BringOutFailed,
    Applying,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkEvent {
    BringOut,
    Apply,
    Answered(bool),
    Reset,
}

impl Work {
    #[must_use]
    pub fn on(self, event: WorkEvent) -> Self {
        match (self, event) {
            (_, WorkEvent::Reset) => Self::Idle,
            (Self::Idle | Self::BringOutFailed, WorkEvent::BringOut) => Self::BringingOut,
            (Self::Idle | Self::BringOutFailed, WorkEvent::Apply) => Self::Applying,
            (Self::BringingOut, WorkEvent::Answered(false)) => Self::BringOutFailed,
            (Self::BringingOut | Self::Applying, WorkEvent::Answered(_)) => Self::Idle,
            _ => self,
        }
    }
}

#[derive(Default)]
pub(super) struct Detail {
    id: Option<String>,
    tab: Tab,
    work: Work,
    second: i64,
    open_file: Option<DiffOf>,
    diffs: FileDiffs,
    summary: Vec<usize>,
    context: Resource<String>,
    proposed: Resource<Vec<ProposalFile>>,
    offered: Offered,
    offered_from: Option<(usize, usize, Arc<SpecWorkspace>)>,
    pub log: log::Log,
}

impl Detail {
    pub fn follows_the_end(&self) -> bool {
        self.id.is_some() && self.tab == Tab::Log
    }
}

fn show_tab(s: &mut AppState, tab: Tab, t: &mut Tx) {
    let d = &mut s.margin_ui.detail;
    d.tab = tab;
    d.open_file = None;
    let going = d.id.as_ref().and_then(|id| s.runs.iter().find(|r| &r.id == id)).is_some_and(|r| r.is_active());
    if tab == Tab::Log && going {
        t.scroll_to_bottom_instant(VIEWPORT);
    }
}

pub(super) fn follow(s: &mut AppState, t: &mut Tx) -> bool {
    let opened = s.margin_ui.detail.id != s.open_run;
    if opened {
        let d = &mut s.margin_ui.detail;
        d.id = s.open_run.clone();
        d.work = d.work.on(WorkEvent::Reset);
        d.summary.clear();
        d.log.forget();
        d.offered = Offered::default();
        d.offered_from = None;
        let waits = |phase: &Phase| matches!(phase, Phase::Applying | Phase::Declining);
        s.incoming_ui.reviews.retain(|(source, ..), phase| *source != Source::Run || waits(phase));
    }
    let Some(r) = s.margin_ui.detail.id.as_ref().and_then(|id| s.runs.iter().find(|r| &r.id == id)).cloned() else { return opened };
    if opened {
        show_tab(s, if r.is_active() { Tab::Log } else { Tab::Summary }, t);
    }
    let mut changed = opened;
    if facts::ticking(&r) {
        let second = s.margin_ui.now.div_euclid(1000);
        changed |= std::mem::replace(&mut s.margin_ui.detail.second, second) != second;
        t.wake_at_unix_key(TICK, (second + 1) * 1000);
    }
    let head = r.outcome.as_ref().and_then(|o| o.head_commit.clone()).unwrap_or_default();
    let wanted = s.margin_ui.detail.open_file.clone().map(|of| (of, head.clone()));
    changed |= runs::follow_file_diffs(s, t, |s| &mut s.margin_ui.detail.diffs, wanted);
    changed
        | match s.margin_ui.detail.tab {
            Tab::Context => store::follow_resource(
                s,
                t,
                |s| &mut s.margin_ui.detail.context,
                &r.id,
                "",
                || Request::RunContext { id: r.id.clone() },
                |r| if let Reply::Context(v) = r { Some(v) } else { None },
            ),
            Tab::Log => log::follow(s, t, &r),
            Tab::Proposals => {
                let asked = store::follow_resource(
                    s,
                    t,
                    |s| &mut s.margin_ui.detail.proposed,
                    &r.id,
                    &head,
                    || Request::RunProposals { id: r.id.clone() },
                    |r| if let Reply::Proposals(v) = r { Some(v) } else { None },
                );
                asked | compare_offers(s)
            }
            _ => false,
        }
}

fn compare_offers(s: &mut AppState) -> bool {
    let d = &mut s.margin_ui.detail;
    let (Shown::Ready(files) | Shown::Refreshing(files) | Shown::Failed { data: Some(files), .. }) = d.proposed.shown(d.proposed.key()) else { return false };
    let from = (files.as_ptr() as usize, files.len());
    if d.offered_from.as_ref().is_some_and(|(at, len, spec)| (*at, *len) == from && Arc::ptr_eq(spec, &s.spec)) {
        return false;
    }
    d.offered = Offered::of(files.clone(), &s.files);
    d.offered_from = Some((from.0, from.1, s.spec.clone()));
    true
}

fn proposals(l: L, s: &AppState, r: &Run, may: bool) -> El {
    let d = &s.margin_ui.detail;
    let failure = match d.proposed.shown(&r.id) {
        Shown::Loading => return note(l, "Reading what the run proposes…"),
        Shown::Failed { error, data: None } => return note(l, error).color(l.color.bad),
        Shown::Failed { error, .. } => Some(note(l, format!("The run’s proposals could not be read again: {error}")).color(l.color.warn)),
        _ => None,
    };
    col().w_full().gap(10.).children(failure).child(proposal_list(l, s, (Source::Run, &r.id), &d.offered, &r.proposal_decisions, may))
}

fn perform(s: &mut AppState, t: &mut Tx, id: &str, event: WorkEvent) {
    let d = &mut s.margin_ui.detail;
    let next = d.work.on(event);
    if next == d.work {
        return;
    }
    d.work = next;
    let run = id.to_owned();
    let then = move |s: &mut AppState, _: &mut Tx, ok| {
        let d = &mut s.margin_ui.detail;
        if d.id.as_ref() == Some(&run) {
            d.work = d.work.on(WorkEvent::Answered(ok));
        }
    };
    if next == Work::BringingOut { store::bring_out_again(s, t, id, then) } else { store::apply_run_code(s, t, id, then) }
}

fn action(l: L, r: &Run, key: &str, label: &str, f: impl Fn(&mut AppState, &mut Tx, &str) + 'static) -> kit::Button {
    let id = r.id.clone();
    kit::button(l, format!("detail-{key}"), label).small().on_press(move |s, t| f(s, t, &id))
}

fn started(r: &Run) -> bool {
    r.started_at.is_some() && !matches!(r.end_reason, Some(End::SetupFailed | End::SpawnFailed))
}

fn can_continue(s: &AppState, r: &Run) -> bool {
    s.staleness(r) == store::Staleness::Stale
        && started(r)
        && r.session_id.is_some()
        && r.session_saved != Some(false)
        && !r.worktree_removed
        && !s.runs.iter().any(|c| c.parent_run_id.as_ref() == Some(&r.id))
}

fn actions(l: L, s: &AppState, r: &Run, busy: bool) -> El {
    use kit::icons;
    let mut out = row().w_full().flex_wrap().gap(6.);
    if busy {
        return out.child(action(l, r, "stop", "Stop", store::cancel_run).icon(&icons::SQUARE).el());
    }
    if s.margin_ui.detail.work != Work::BringingOut {
        if store::can_resume(r, &s.runs, s.staleness(r)) {
            out = out.child(
                action(l, r, "resume", "Resume", store::resume_run)
                    .icon(&icons::ROTATE_CW)
                    .tip("Pick up where it stopped, in the same worktree and session. The specification has not changed.")
                    .primary()
                    .el(),
            );
        }
        if can_continue(s, r) {
            out = out.child(
                action(l, r, "continue", "Continue with spec changes", store::continue_run)
                    .icon(&icons::CORNER_DOWN_RIGHT)
                    .tip("Carry on in the same worktree and session, giving the agent only what changed in the specification")
                    .primary()
                    .el(),
            );
        }
    }
    for (key, label, icon, tip, verdict) in [
        ("adopt", "Adopted", &icons::THUMBS_UP, "Record that you kept this run’s work", RunVerdict::Adopted),
        ("reject", "Rejected", &icons::THUMBS_DOWN, "Record that you set this run’s work aside", RunVerdict::Rejected),
    ] {
        let on = r.verdict == Some(verdict);
        out = out.child(action(l, r, key, label, move |s, t, id| store::set_verdict(s, t, id, (!on).then_some(verdict))).icon(icon).tip(tip).pressed(on).el());
    }
    if !r.worktree_removed && r.worktree_path.is_some() {
        let place = match r.isolation {
            Some(RunIsolation::Container { .. }) => " The run’s container goes too.",
            Some(RunIsolation::Sandbox { .. }) => " The run’s sandbox goes too.",
            None => "",
        };
        let message = format!(
            "What is uncommitted in the folder is committed to the run’s branch first; if that fails, nothing is removed. Files that git ignores go with the folder.{place} The branch and this record are kept."
        );
        out = out.child(
            action(l, r, "remove", "Remove worktree", move |s, _, id| {
                let id = id.to_owned();
                s.ask(kit::Question::new("Remove this run’s worktree?", message.clone(), "Remove worktree", move |s, t| {
                    store::remove_run_worktree(s, t, &id)
                }));
            })
            .icon(&icons::FOLDER_X)
            .tip("Delete the worktree folder. The branch and this record are kept.")
            .el(),
        );
    }
    let branch = r.branch.as_ref().map(|b| format!(" {b}")).unwrap_or_default();
    let kept = if r.undone.is_some() { ", what was kept from its check" } else { "" };
    let message = format!("Its worktree with everything in it, its branch{branch}{kept} and its record are removed; this cannot be undone.");
    out.child(
        action(l, r, "delete", "Delete", move |s, _, id| {
            let id = id.to_owned();
            s.ask(kit::Question::new("Delete this run?", message.clone(), "Delete run", move |s, t| store::delete_run(s, t, &id)).danger());
        })
        .icon(&icons::TRASH_2)
        .danger()
        .el(),
    )
}

fn leftovers(l: L, left: &Leftovers) -> El {
    let (said, ink) = match left {
        Leftovers::Uncommitted { why, files, more } => {
            let more = if *more == 0 { String::new() } else { format!(" and {more} more") };
            let said = format!(
                "Not all of its work is in its result. When it ended, this was uncommitted and only in its worktree: {}{more}. {}.",
                files.join(", "),
                capitalised(why)
            );
            (said, l.color.warn)
        }
        Leftovers::Committed { commit } => {
            let short = &commit[..commit.floor_char_boundary(8)];
            (format!("What was uncommitted in its worktree when that was removed is in commit {short} on its branch."), l.color.ink_2)
        }
    };
    boxed(l, kit::value(l, said).wrap_anywhere().color(ink))
}

fn undone(l: L, s: &AppState, name: &str) -> El {
    let said = "What had changed in the worktree since the check began, by the check or by you, was kept in git until this run is deleted, as";
    let name = pair().child(kit::value(l, name).font(l.text.code_small).wrap_anywhere().grow(1.).shrink()).child(kit::copy_button(
        l,
        s,
        "detail-copy-undone",
        "Copy the name",
        name,
        Size::Small,
    ));
    boxed(l, col().w_full().gap(4.).child(note(l, said)).child(name))
}

fn capitalised(sentence: &str) -> String {
    let mut letters = sentence.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

const fn ending(reason: End) -> Option<&'static str> {
    Some(match reason {
        End::AgentError => "The agent reported an error.",
        End::UsageLimit => "Stopped by the account’s usage limit.",
        End::SignIn => "The agent is not signed in, or its sign-in was refused. Sign in again in the agent’s own tool.",
        End::ProviderError => "The model provider failed.",
        End::SetupFailed => "The setup command failed, so the agent was not started.",
        End::Cancelled => "Cancelled before it finished.",
        End::Timeout => "Stopped because it ran past the time limit.",
        End::Interrupted => "Sakuban stopped while this run was in progress.",
        End::SpawnFailed => "The agent could not be started.",
        End::Completed | End::BringOutFailed => return None,
    })
}

fn usage(l: L, r: &Run) -> El {
    let c = &l.color;
    let u = &r.usage;
    let figure = |name: &str, value: String| row().gap(4.).child(note(l, name)).child(code(l, value).color(c.ink));
    let priced = u.counts.cost_usd.is_some() && u.cost_is_estimate;
    let hint = if u.cost_is_estimate { "Priced at list rates. On a subscription this is not what you were charged." } else { "As reported by the agent" };
    let mut line = row()
        .w_full()
        .flex_wrap()
        .gaps(4., 16.)
        .child(figure("Cost", store::format_cost(u.counts.cost_usd)).children(priced.then(|| note(l, "at list price"))).help(hint))
        .child(figure("Turns", store::format_exact(u.turns)));
    if let Some(v) = u.counts.reasoning_tokens {
        line = line.child(figure("Reasoning", store::format_tokens(Some(v))).help(format!("Reasoning tokens: {}", store::format_exact(Some(v)))));
    }
    if !u.complete {
        line = line.child(note(l, if r.is_active() { "counting…" } else { "final totals not reported" }).color(c.warn));
    }
    let ruled = |el: El| el.pt(8.).border_sides([1., 0., 0., 0.], c.rule);
    let mut out = kit::card(l).padding(12.).gap(10.).child(runs::token_figures(l, &u.counts)).child(ruled(line));
    if u.by_model.len() > 1 {
        let f = store::format_tokens;
        out = out.child(ruled(col().w_full().gap(2.).children(u.by_model.iter().map(|(model, v)| {
            pair().child(code(l, model).color(c.ink_2).grow(1.).shrink().min_w(0.)).child(
                code(l, format!("in {} · out {} · cache {}/{}", f(v.input_tokens), f(v.output_tokens), f(v.cache_read_tokens), f(v.cache_write_tokens)))
                    .color(c.ink_2),
            )
        }))));
    }
    out
}

fn bring_out(l: L, s: &AppState, r: &Run) -> Option<El> {
    let held = |x: &Arc<Run>| x.parent_run_id.as_ref() == Some(&r.id) && (x.is_active() || x.started_at.is_some());
    if r.end_reason != Some(End::BringOutFailed) || r.isolation.is_none() || r.agent_ending.is_none() || s.runs.iter().any(held) {
        return None;
    }
    let work = s.margin_ui.detail.work;
    let label = match work {
        Work::BringOutFailed => "Try bringing it out again",
        Work::BringingOut => "Bringing the work out…",
        _ => "Bring the work out again",
    };
    let button = action(l, r, "bring", label, |s, t, id| perform(s, t, id, WorkEvent::BringOut))
        .icon(&kit::icons::DOWNLOAD)
        .tip("Reads the work out of its container or sandbox again, keeping what it left there. The run’s own ending comes back when the work does.")
        .disabled(work == Work::BringingOut);
    Some(row().child(if work == Work::BringOutFailed { button } else { button.primary() }.el()))
}

pub(super) fn body(l: L, s: &AppState, r: &Arc<Run>) -> El {
    let c = &l.color;
    let d = &s.margin_ui.detail;
    let busy = r.is_active() || store::check_state(r) == store::CheckState::Running;
    let may = !s.read_only && s.run_mode == RunMode::Execute;
    let when = store::format_date_time(Some(r.started_at.as_ref().unwrap_or(&r.created_at)));
    let took = store::format_duration(store::run_duration_ms(r, s.margin_ui.now));
    let ran_as = r.resolved_model.as_ref().filter(|m| r.model.as_ref() != Some(m)).map(|m| format!(" · ran as {m}")).unwrap_or_default();
    let mut top =
        col()
            .w_full()
            .gap(8.)
            .child(row().child(
                kit::button(l, "detail-back", "All runs").icon(&kit::icons::ARROW_LEFT).small().quiet().on_press(|s, t| store::open_run(s, t, None)).el(),
            ))
            .child(
                col()
                    .w_full()
                    .gap(2.)
                    .child(
                        row()
                            .w_full()
                            .items_start()
                            .gap(8.)
                            .child(text(store::run_label(r)).font(l.text.title).wrap().grow(1.).shrink())
                            .child(runs::run_status(l, r)),
                    )
                    .child(note(l, format!("{:?} · {took} · started {when}{ran_as}", r.scope))),
            );
    if let Some(error) = r.error.as_deref().or_else(|| r.end_reason.and_then(ending)) {
        top = top.child(boxed(l, kit::value(l, error).wrap_anywhere().color(c.bad)).key("detail-ending"));
    }
    top = top.children(r.leftovers.as_ref().map(|left| leftovers(l, left).key("detail-leftovers")));
    top = top.children(r.undone.as_ref().map(|name| undone(l, s, name).key("detail-undone")));
    if r.end_reason == Some(End::UsageLimit) {
        let resets = r.resets_at.as_deref().map(|v| format!("The limit resets {}.", store::format_date_time(Some(v))));
        top = top.child(kit::value(l, resets.unwrap_or_else(|| "The agent did not say when the limit resets.".into())).color(c.ink_2).key("detail-resets"));
    }
    if may {
        top = top.children(bring_out(l, s, r));
    }
    top = top.child(usage(l, r).key("detail-usage")).child(facts::body(l, s, r).key("detail-facts"));
    if may {
        top = top.child(actions(l, s, r, busy).key("detail-actions"));
    }
    let count = r.outcome.as_ref().map_or(0, |o| o.files.len());
    let mut tabs = vec![choice(Tab::Summary, "Summary"), choice(Tab::Changes, if count == 0 { "Changes".into() } else { format!("Changes {count}") })];
    if r.outcome.as_ref().is_some_and(|o| !o.spec_files.is_empty()) {
        tabs.push(choice(Tab::Proposals, "Proposals"));
    }
    tabs.extend([choice(Tab::Log, "Log"), choice(Tab::Context, "Context")]);
    let panel = match d.tab {
        Tab::Summary => match r.outcome.as_ref().and_then(|o| o.summary.as_deref()).filter(|v| !v.is_empty()) {
            Some(v) => summary(l, s, r, v),
            None if r.is_active() => note(l, "The agent has not finished yet. The log shows what it is doing."),
            None => note(l, "The agent left no closing summary."),
        },
        Tab::Changes => changes(l, s, r, may && !busy),
        Tab::Proposals => col().w_full().gap(10.).child(proposals(l, s, r, may)).child(kit::separator(l)).child(note(l, "Files the run changed")).child(files(
            l,
            r,
            DiffScope::Spec,
        )),
        Tab::Log => log::body(l, s, r),
        Tab::Context => match d.context.shown(&r.id) {
            Shown::Ready(v) | Shown::Refreshing(v) => col()
                .w_full()
                .gap(6.)
                .child(pair().child(note(l, "Exactly what this run was given.").grow(1.)).child(kit::copy_button(
                    l,
                    s,
                    "detail-copy-context",
                    "Copy the context",
                    v,
                    Size::Small,
                )))
                .child(long::mono(l, "detail-context", v.as_str())),
            Shown::Failed { error, .. } => note(l, error).color(c.bad),
            Shown::Loading => note(l, "Loading…"),
        },
    };
    col()
        .key("detail")
        .w_full()
        .child(col().w_full().px(12.).pt(12.).pb(16.).child(top))
        .child(kit::tabs(l, "detail-tabs", "Run", tabs, &d.tab, show_tab))
        .child(col().w_full().padding(12.).child(panel))
}

fn changes(l: L, s: &AppState, r: &Arc<Run>, may_apply: bool) -> El {
    let Some(o) = &r.outcome else { return note(l, "Changes are measured when the run ends.") };
    let base = r.base_commit.as_deref().map_or("", |v| &v[..v.floor_char_boundary(7)]);
    let mut out = col().w_full().gap(8.).child(
        row().center_y().gap(5.).child(note(l, format!("{} since", store::plural(o.commits.len(), "commit")))).child(code(l, base)).child(runs::lines_changed(
            l,
            l.text.code_small,
            l.color.ink_3,
            o.added,
            o.removed,
        )),
    );
    if o.head_commit.is_none() && !o.files.is_empty() {
        let branch = r.branch.as_deref().unwrap_or_default();
        let why = format!(
            "Sakuban has no note of the commit this run ended with, so these changes can be neither shown nor applied. Compare or merge its branch {branch} with git instead."
        );
        out = out.child(note(l, why).color(l.color.warn));
    } else if may_apply && !o.files.is_empty() {
        let branch = s.git.as_ref().and_then(|g| g.branch.as_deref()).unwrap_or("my checkout");
        let (label, words) = match &r.applied_at {
            Some(at) => ("Apply again".into(), format!("Applied and staged {}.", store::format_date_time(Some(at)))),
            None => (format!("Apply to {branch}"), "Stages them in your checkout to review. Nothing is committed.".into()),
        };
        let button = action(l, r, "apply", &label, |s, t, id| perform(s, t, id, WorkEvent::Apply))
            .icon(&kit::icons::DOWNLOAD)
            .tip("Copies these changes into your own checkout and stages them. Nothing is committed, and nothing is changed unless every file applies.")
            .disabled(s.margin_ui.detail.work == Work::Applying);
        out = out.child(pair().child(if r.applied_at.is_none() { button.primary() } else { button }.el()).child(note(l, words).grow(1.).shrink()));
    }
    out.child(files(l, r, DiffScope::Code))
}

fn listed(r: &Run, scope: DiffScope) -> &[FileChange] {
    match &r.outcome {
        Some(o) if scope == DiffScope::Spec => &o.spec_files,
        Some(o) => &o.files,
        None => &[],
    }
}

fn file(l: L, s: &AppState, r: &Run, scope: DiffScope, f: &FileChange) -> El {
    let c = &l.color;
    let key = format!("detail-file-{}", key_of(&f.path));
    let of = DiffOf { id: r.id.clone(), path: f.path.clone(), scope, against: None };
    let open = s.margin_ui.detail.open_file.as_ref() == Some(&of);
    let next = (!open).then(|| of.clone());
    let word = match f.status {
        FileChangeStatus::Added => "added",
        FileChangeStatus::Modified => "modified",
        FileChangeStatus::Deleted => "deleted",
        FileChangeStatus::Renamed => "renamed",
    };
    let help = f.old_path.as_ref().map_or_else(|| f.path.clone(), |old| format!("{old} → {}", f.path));
    let small = TextStyle { size: 11., line_height: 17., ..l.text.code };
    let faint = if open { c.ink_2 } else { c.ink_3 };
    let head = pair()
        .key(&key)
        .role("button")
        .label(format!("{}, {word}", f.path))
        .focusable(true)
        .expanded(open)
        .px(10.)
        .py(6.)
        .radius(l.radius.control)
        .on_press(move |s: &mut AppState, _: &mut Tx| s.margin_ui.detail.open_file = next.clone())
        .child(text(&f.path).font(TextStyle { size: 11.5, ..small }).color(c.ink).truncate_middle().help(help).grow(1.).shrink().min_w(0.))
        .child(if f.binary { note(l, "binary").color(faint) } else { runs::lines_changed(l, small, faint, f.added, f.removed) })
        .child(note(l, word).color(faint).w(56.).align(rune::Align::End));
    let head = if open { head.fill(c.quiet_active) } else { head.hover_fill(c.quiet_hover) };
    col().w_full().pb(4.).child(head).children(open.then(|| runs::run_file_diff(l, &format!("{key}-diff"), &s.margin_ui.detail.diffs, &of)))
}

fn files(l: L, r: &Arc<Run>, scope: DiffScope) -> El {
    let count = listed(r, scope).len();
    if count == 0 {
        return note(l, if scope == DiffScope::Spec { "This run did not touch the specification." } else { "No files were changed." });
    }
    let (keyed, drawn) = (Arc::clone(r), Arc::clone(r));
    col().key(format!("detail-files-{scope:?}")).w_full().growth(GrowthSpec::default()).instant_changes().virtual_rows(
        count,
        34.,
        move |_: &AppState, at| format!("file-{}", key_of(&listed(&keyed, scope)[at].path)).into(),
        move |s: &AppState, at| file(l, s, &drawn, scope, &listed(&drawn, scope)[at]),
    )
}

fn summary(l: L, s: &AppState, r: &Run, v: &str) -> El {
    let turned = &s.margin_ui.detail.summary;
    let from = v.floor_char_boundary(turned.last().copied().unwrap_or(0).min(v.len()));
    let end = long::pieces(&v[from..], PAGE).first().map_or(v.len(), |piece| from + piece.end);
    let mut out = col().w_full().gap(6.);
    if v.len() > PAGE {
        let place = format!("{}% of a long summary", (end * 100).div_ceil(v.len()).min(100));
        out = out.child(
            pair()
                .child(note(l, place).grow(1.))
                .child(
                    kit::button(l, "summary-prev", "Previous")
                        .small()
                        .disabled(turned.is_empty())
                        .on_press(|s, _| {
                            s.margin_ui.detail.summary.pop();
                        })
                        .el(),
                )
                .child(kit::button(l, "summary-next", "Next").small().disabled(end == v.len()).on_press(move |s, _| s.margin_ui.detail.summary.push(end)).el())
                .child(kit::copy_button(l, s, "summary-copy", "Copy the whole summary", v, Size::Small)),
        );
    }
    let chapter = s.spec.section(&r.section_ref).map_or("", |x| &x.chapter_key);
    out.child(
        kit::markdown(l, "detail-summary", &v[from..end], kit::Prose::Card)
            .links(|target| kit::Linked::in_spec(&s.spec, chapter, target))
            .on_link(|s, reference, t| store::select(s, t, Some(reference), true))
            .pictures(s.pictures())
            .selectable(true)
            .el(),
    )
}
