use super::*;
use rune::TextEdit;
use sakuban_core::{Commit, Reply, Request, SectionVersion, section_source};
use store::{Resource, Shown};
#[derive(Default)]
pub(super) struct History {
    message: TextEdit,
    phase: Checkpoint,
    versions: Resource<Vec<SectionVersion>>,
    commits: Resource<Vec<Commit>>,
    chapter: Option<String>,
    expanded: Option<usize>,
}
#[derive(Default, PartialEq)]
enum Checkpoint {
    #[default]
    Editing,
    Saving,
}
enum Event {
    Submit,
    Answered,
}
impl Checkpoint {
    fn on(&mut self, event: Event) -> bool {
        match (&self, event) {
            (Self::Editing, Event::Submit) => *self = Self::Saving,
            (Self::Saving, Event::Answered) => *self = Self::Editing,
            _ => return false,
        }
        true
    }
}
fn save(s: &mut AppState, t: &mut Tx) {
    let h = &mut s.margin_ui.history;
    if !h.phase.on(Event::Submit) {
        return;
    }
    let msg = h.message.text.trim().to_owned();
    store::checkpoint(s, t, if msg.is_empty() { "Update specification" } else { &msg }, |s, _, ok| {
        let h = &mut s.margin_ui.history;
        if h.phase.on(Event::Answered) && ok {
            h.message = Default::default()
        }
    })
}
pub(super) fn follow(s: &mut AppState, t: &mut Tx) -> bool {
    let Some(git) = &s.git else { return false };
    let Some(x) = s.selected.as_deref().and_then(|r| s.spec.section(r)) else { return false };
    let Some(c) = s.spec.by_ref.get(&x.reference).map(|at| &s.spec.chapters[at.chapter]) else { return false };
    let path = c.path.clone();
    let id = x.reference.clone();
    let head = git.head.clone().unwrap_or_default();
    let rev = format!("{head}:{path:?}:{:?}", x.title);
    let changed = store::follow_resource(
        s,
        t,
        |s| &mut s.margin_ui.history.versions,
        &id,
        &rev,
        || Request::SectionHistory { reference: id.clone() },
        |r| if let Reply::Versions(v) = r { Some(v) } else { None },
    );
    let h = &mut s.margin_ui.history;
    if changed {
        h.expanded = Some(0)
    }
    if h.chapter.as_ref() != Some(&path) {
        h.chapter = None;
        return changed;
    }
    changed
        | store::follow_resource(
            s,
            t,
            |s| &mut s.margin_ui.history.commits,
            &path,
            &head,
            || Request::History { path: Some(path.clone()) },
            |r| if let Reply::Commits(v) = r { Some(v) } else { None },
        )
}
pub(super) fn body(l: L, s: &AppState, x: &Section) -> El {
    let mut out = stack();
    let Some(git) = &s.git else {
        return out.child(words(
            l,
            "margin-no-git",
            "This workspace is not a git repository, so there is no history to show. Run `git init` in it to keep history and to start runs.",
        ));
    };
    let h = &s.margin_ui.history;
    let dirty = &git.dirty_spec_files;
    if !dirty.is_empty() {
        let busy = h.phase == Checkpoint::Saving;
        let more = if dirty.len() > 4 { format!(" and {} more", dirty.len() - 4) } else { String::new() };
        out = out.child(
            kit::card(l)
                .key("margin-dirty")
                .padding(12.)
                .gap(8.)
                .child(note(
                    l,
                    format!("{} changed since the last commit: {}{more}", store::plural(dirty.len(), "chapter"), dirty[..dirty.len().min(4)].join(", ")),
                ))
                .child(
                    pair()
                        .child(
                            kit::text_field(l, "margin-message", "Checkpoint message", &h.message, |s| &mut s.margin_ui.history.message)
                                .placeholder("What changed in the specification")
                                .small()
                                .disabled(busy)
                                .on_submit(save)
                                .el()
                                .grow(1.)
                                .shrink(),
                        )
                        .child(
                            kit::button(l, "margin-checkpoint", if busy { "Saving…" } else { "Checkpoint" })
                                .small()
                                .primary()
                                .icon(&kit::icons::GIT_COMMIT_HORIZONTAL)
                                .tip("Commit the specification folder, and only that folder")
                                .disabled(busy)
                                .on_press(save)
                                .el(),
                        ),
                ),
        );
    }
    let Some(c) = s.spec.by_ref.get(&x.reference).map(|at| &s.spec.chapters[at.chapter]) else { return out };
    let age = |a: &Commit| store::format_ago(Some(&a.date), s.margin_ui.now);
    let data = match h.versions.shown(&x.reference) {
        Shown::Loading => {
            out = out.child(note(l, "Reading history…").key("margin-reading"));
            None
        }
        Shown::Failed { error, data } => {
            out = out.child(note(l, error).color(l.color.bad).key("margin-unread"));
            data
        }
        Shown::Ready(v) | Shown::Refreshing(v) => Some(v),
    };
    if let Some(v) = data {
        let working = SectionVersion { source: section_source(c, x), title: x.title.clone(), commit: None };
        let mut all: Vec<_> = v.iter().filter(|a| a.commit.is_some()).collect();
        if all.first().is_none_or(|a| a.source != working.source) {
            all.insert(0, &working)
        }
        for (i, a) in all.iter().enumerate() {
            let (name, sha, by) = a.commit.as_ref().map_or(("Uncommitted changes", "working copy", "Not yet in a checkpoint".into()), |b| {
                (b.subject.as_str(), b.short_sha.as_str(), format!("{} · {}", b.author, age(b)))
            });
            let open = h.expanded == Some(i);
            let mut card = kit::card(l).child(
                col()
                    .w_full()
                    .padding(10.)
                    .gap(4.)
                    .key(format!("margin-version-{i}"))
                    .role("button")
                    .label(name)
                    .expanded(open)
                    .focusable(true)
                    .on_press(move |s: &mut AppState, _: &mut Tx| s.margin_ui.history.expanded = (!open).then_some(i))
                    .child(pair().child(line(name)).child(code(l, sha)))
                    .child(note(l, by)),
            );
            if open {
                if i + 1 == all.len() {
                    card = card.child(note(l, "The section as first written.").px(10.))
                }
                card = card.child(if let Some(prev) = all.get(i + 1) {
                    crate::runs::text_diff(l, &format!("margin-version-{i}-diff"), &prev.source, &a.source)
                } else {
                    long::mono(l, &format!("margin-version-{i}-text"), a.source.as_str())
                })
            }
            out = out.child(card)
        }
    }
    let path = c.path.clone();
    let open = h.chapter.as_ref() == Some(&path);
    out = out.child(
        kit::button(l, "margin-commits", format!("{} every commit to {path}", if open { "Hide" } else { "Show" }))
            .small()
            .quiet()
            .on_press(move |s, _| s.margin_ui.history.chapter = (!open).then(|| path.clone()))
            .el()
            .expanded(open),
    );
    if open {
        match h.commits.shown(&c.path) {
            Shown::Loading => out = out.child(note(l, "Reading commits…")),
            Shown::Failed { data: None, error } => out = out.child(note(l, error).color(l.color.bad).key("margin-unread")),
            Shown::Ready(v) | Shown::Refreshing(v) | Shown::Failed { data: Some(v), .. } => {
                if v.is_empty() {
                    out = out.child(note(l, "This chapter has not been committed yet."))
                }
                for a in v {
                    out = out.child(pair().child(code(l, &a.short_sha)).child(line(&a.subject).help(&a.subject)).child(note(l, age(a)).help(&a.author)))
                }
            }
        }
    }
    out
}
