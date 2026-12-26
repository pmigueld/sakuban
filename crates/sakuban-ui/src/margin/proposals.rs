use super::*;
use sakuban_core::{MergeChoice, MergeResult, Proposal, ProposalDecision, ProposalFile, ProposalKind as Kind, Run, chapter_key_of, list_proposals, merge};
use std::collections::BTreeMap;
use std::rc::Rc;
use store::{ProposalApplyOptions, ProposalApplyOutcome as Outcome, Shown};
pub(super) type Reviews = BTreeMap<(String, String), Phase>;
#[derive(Default)]
pub(super) enum Phase {
    #[default]
    Reviewing,
    Choosing(Rc<Proposal>, Vec<Option<MergeChoice>>),
    Applying,
    Declining,
    Stale,
    Refused,
    Done,
    Declined,
}
#[derive(Clone)]
enum Event {
    Accept(usize),
    Choose(usize, MergeChoice),
    Apply,
    Back,
    Decline,
    Applied(Outcome),
    Declined(bool),
    Review,
}
enum Effect {
    Accept(Option<Vec<MergeChoice>>),
    Decline,
}
impl Phase {
    fn on(&mut self, p: &Rc<Proposal>, e: Event) -> Option<Effect> {
        use Phase::*;
        if matches!(self,Choosing(old,_) if old!=p) {
            *self = Stale
        }
        match (&mut *self, e) {
            (Reviewing, Event::Accept(0)) => {
                *self = Applying;
                return Some(Effect::Accept(None));
            }
            (Reviewing, Event::Accept(n)) => *self = Choosing(p.clone(), vec![None; n]),
            (Choosing(_, v), Event::Choose(i, c)) => {
                if let Some(x) = v.get_mut(i) {
                    *x = Some(c)
                }
            }
            (Choosing(_, v), Event::Apply) => {
                let choices = v.iter().copied().collect::<Option<Vec<_>>>()?;
                *self = Applying;
                return Some(Effect::Accept(Some(choices)));
            }
            (Choosing(..), Event::Back) | (Stale | Refused | Declined, Event::Review) => *self = Reviewing,
            (Reviewing, Event::Decline) => {
                *self = Declining;
                return Some(Effect::Decline);
            }
            (Applying, Event::Applied(outcome)) => {
                *self = match outcome {
                    Outcome::Applied => Done,
                    Outcome::Stale => Stale,
                    Outcome::Refused => Refused,
                }
            }
            (Declining, Event::Declined(ok)) => *self = if ok { Declined } else { Refused },
            _ => {}
        }
        None
    }
}
#[derive(Clone)]
struct Review {
    id: String,
    p: Rc<Proposal>,
    i: usize,
}
impl Review {
    fn key(&self) -> (String, String) {
        (self.id.clone(), self.p.key.clone())
    }
    fn send(&self, s: &mut AppState, t: &mut Tx, event: Event) {
        let next = self.clone();
        match s.margin_ui.reviews.entry(self.key()).or_default().on(&self.p, event) {
            Some(Effect::Accept(choices)) => store::accept_proposal(
                s,
                t,
                &self.id,
                &self.p,
                ProposalApplyOptions { choices, consent_to_remove_edits: matches!(self.p.kind, Kind::Remove | Kind::RemoveChapter) },
                move |s, t, o| next.send(s, t, Event::Applied(o)),
            ),
            Some(Effect::Decline) => {
                store::decide_proposal(s, t, &self.id, &self.p.key, Some(ProposalDecision::Declined), move |s, t, ok| next.send(s, t, Event::Declined(ok)))
            }
            None => {}
        }
    }
    fn button(&self, l: L, key: &str, label: &str, e: Event) -> kit::Button {
        let review = self.clone();
        kit::button(l, format!("proposal-{key}-{}", self.i), label).small().on_press(move |s, t| review.send(s, t, e.clone()))
    }
    fn card(&self, l: L, s: &AppState, may: bool) -> El {
        use Phase::*;
        let p = &self.p;
        let (kind, accept) = match p.kind {
            Kind::Change => ("Rewords this section", "Accept"),
            Kind::Add => ("Adds a section", "Add it"),
            Kind::Remove => ("Removes this section and what is beneath it", "Remove it"),
            Kind::NewChapter => ("Adds a chapter", "Add the chapter"),
            Kind::RemoveChapter => ("Removes this chapter", "Remove the chapter"),
        };
        let phase = match s.margin_ui.reviews.get(&self.key()) {
            Some(Choosing(prev, _)) if prev != p => &Stale,
            Some(v) => v,
            None => &Reviewing,
        };
        let chapter = chapter_key_of(&p.path);
        let mut out = kit::card(l).padding(10.).gap(6.);
        out = out
            .child(if let Some(id) = &p.section_id {
                let reference = format!("{chapter}#{id}");
                kit::button(l, format!("proposal-open-{}", self.i), &p.title)
                    .small()
                    .quiet()
                    .on_press(move |s, t| store::select(s, t, Some(&reference), true))
                    .el()
            } else {
                text(&p.title).font(l.text.ui_strong)
            })
            .child(note(l, format!("{kind} · {}", p.path)));
        let merged = (p.edited && p.kind == Kind::Change).then(|| merge(&p.base, &p.current, &p.proposed));
        let (after, overlap) = match &merged {
            Some(MergeResult::Clean(v)) => (v, &[][..]),
            Some(MergeResult::Conflicts(v)) => (&p.proposed, v.as_slice()),
            None => (&p.proposed, &[][..]),
        };
        if p.edited {
            out = out.child(
                note(
                    l,
                    if p.kind != Kind::Change {
                        "Accepting removes the changes you made since the run started."
                    } else if overlap.is_empty() {
                        "Your changes are kept. The run’s changes are merged around them."
                    } else {
                        "Your lines and the run’s overlap. Choose what to keep in each part."
                    },
                )
                .color(l.color.warn),
            )
        }
        out = out.child(crate::runs::text_diff(l, &p.current, after));
        for (j, c) in overlap.iter().enumerate() {
            out = out.child(kit::label(l, format!("Overlapping part {} of {}", j + 1, overlap.len())));
            for (label, value, deleted) in [("Yours", &c.mine, c.mine_deleted), ("The run’s", &c.theirs, c.theirs_deleted)] {
                out = out.child(note(l, label)).child(kit::mono_block(
                    l,
                    if deleted {
                        "Deleted"
                    } else if value.is_empty() {
                        "A blank line"
                    } else {
                        value
                    },
                ))
            }
            if may && let Choosing(_, v) = phase {
                let mut choices = pair();
                for (label, choice) in [("Yours", MergeChoice::Mine), ("Theirs", MergeChoice::Theirs), ("Both", MergeChoice::Both)] {
                    choices = choices.child(self.button(l, &format!("choose-{j}-{label}"), label, Event::Choose(j, choice)).pressed(v[j] == Some(choice)).el())
                }
                out = out.child(choices)
            }
        }
        if !may {
            return out;
        }
        let actions = match phase {
            Reviewing => {
                let mut button =
                    self.button(l, "accept", if overlap.is_empty() { accept } else { "Choose what to keep" }, Event::Accept(overlap.len())).primary();
                if matches!(p.kind, Kind::Remove | Kind::RemoveChapter) {
                    let review = self.clone();
                    button = button.on_press(move |s, _| {
                        let r = review.clone();
                        let then = store::unless_changed(s, &chapter, move |s, t| r.send(s, t, Event::Accept(0)));
                        s.ask(
                            kit::Question::new(
                                format!("{kind}: “{}”", review.p.title),
                                format!(
                                    "The text is removed from {}{}.",
                                    review.p.path,
                                    if review.p.edited { ", along with the changes you made since the run started" } else { "" }
                                ),
                                accept,
                                then,
                            )
                            .danger(),
                        )
                    })
                }
                pair().child(button.el()).child(self.button(l, "decline", "Decline", Event::Decline).el())
            }
            Choosing(_, v) => pair()
                .child(self.button(l, "apply", "Apply the choices", Event::Apply).disabled(v.iter().any(Option::is_none)).primary().el())
                .child(self.button(l, "back", "Back", Event::Back).el()),
            Stale | Refused => col()
                .gap(4.)
                .child(note(
                    l,
                    if matches!(phase, Stale) {
                        "The text changed while you were deciding, so nothing was applied. Look again to see it as it is now."
                    } else {
                        "That did not go through. The notice says why."
                    },
                ))
                .child(self.button(l, "review", "Look again", Event::Review).el()),
            Applying => note(l, "Applying…"),
            Declining => note(l, "Declining…"),
            Done => note(l, "Applied."),
            Declined => note(l, "Declined."),
        };
        out.child(actions)
    }
}
pub(super) fn body(l: L, s: &AppState, r: &Run, shown: Shown<Vec<ProposalFile>>, may: bool) -> El {
    let mut out = col().w_full().gap(10.);
    let files = match shown {
        Shown::Loading => return note(l, "Reading what the run proposes…"),
        Shown::Failed { error, data } => {
            out = out.child(note(l, error).color(l.color.bad));
            let Some(v) = data else { return out };
            v
        }
        Shown::Ready(v) | Shown::Refreshing(v) => v,
    };
    let set = list_proposals(files, &|path| s.files.iter().find(|f| f.path == path).map(|f| f.content.to_string()));
    out=out.child(note(l,"This run edited the specification in its worktree. Each edit is offered here on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it."));
    let mut declined = vec![];
    let mut count = 0;
    for (i, p) in set.proposals.into_iter().enumerate() {
        let review = Review { id: r.id.clone(), p: Rc::new(p), i };
        match r.proposal_decisions.get(&review.p.key) {
            Some(ProposalDecision::Accepted) => {}
            Some(ProposalDecision::Declined) => declined.push(review),
            None => {
                count += 1;
                out = out.child(review.card(l, s, may))
            }
        }
    }
    if count == 0 {
        let n = r.proposal_decisions.values().filter(|d| **d == ProposalDecision::Accepted).count();
        out = out.child(note(
            l,
            if n > 0 {
                format!("Nothing is waiting for a decision. {} accepted.", store::plural(n, "proposal"))
            } else if declined.is_empty() && set.beyond.is_empty() {
                "Your specification already says everything this run proposed.".into()
            } else {
                "Nothing is waiting for a decision.".into()
            },
        ))
    }
    if !set.beyond.is_empty() {
        out=out.child(note(l,format!("Some changes cannot be taken a section at a time: front matter or opening text, sections that were moved, or a chapter you no longer have. The file diff below shows them in {}.",set.beyond.join(", "))))
    }
    if !declined.is_empty() {
        out = out.child(kit::collapsible(l, s, "proposal-declined", &format!("{} declined", store::plural(declined.len(), "proposal")), false, vec![], || {
            let mut list = col().w_full();
            for review in declined {
                let mut row = pair().child(line(&review.p.title));
                if may {
                    row = row.child(
                        kit::button(l, format!("proposal-undo-{}", review.i), "Take back")
                            .small()
                            .on_press(move |s, t| {
                                let next = review.clone();
                                store::decide_proposal(s, t, &review.id, &review.p.key, None, move |s, _, ok| {
                                    if ok {
                                        s.margin_ui.reviews.remove(&next.key());
                                    }
                                })
                            })
                            .el(),
                    )
                }
                list = list.child(row)
            }
            list
        }))
    }
    out
}
