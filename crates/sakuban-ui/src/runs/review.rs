use std::collections::BTreeMap;
use std::rc::Rc;

use rune::{El, Tx, col, row, text};
use sakuban_core::{MergeChoice, MergeResult, Proposal, ProposalDecision, ProposalFile, ProposalKind as Kind, SpecFile, chapter_key_of, list_proposals, merge};

use super::text_diff;
use crate::kit::{self, icons};
use crate::state::AppState;
use crate::store::{self, ProposalApplyOptions, ProposalApplyOutcome as Outcome};
use crate::theme::Look;

type L = &'static Look;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    Queued,
    Run,
}

impl Source {
    fn since(self) -> &'static str {
        match self {
            Self::Queued => "it was queued",
            Self::Run => "the run started",
        }
    }

    fn theirs(self) -> &'static str {
        match self {
            Self::Queued => "change",
            Self::Run => "run",
        }
    }

    fn note(self) -> &'static str {
        match self {
            Self::Queued => {
                "Each edit is offered on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it."
            }
            Self::Run => {
                "This run edited the specification in its worktree. Each edit is offered here on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it."
            }
        }
    }
}

pub type Reviews = BTreeMap<(Source, String, String), Phase>;
#[derive(Default)]
pub enum Phase {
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
    pub fn name(&self) -> &'static str {
        match self {
            Self::Reviewing => "reviewing",
            Self::Choosing(..) => "choosing",
            Self::Applying => "applying",
            Self::Declining => "declining",
            Self::Stale => "stale",
            Self::Refused => "refused",
            Self::Done => "done",
            Self::Declined => "declined",
        }
    }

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
#[derive(Default)]
pub struct Offered {
    pub files: Vec<ProposalFile>,
    pub proposals: Vec<Rc<Proposal>>,
    pub beyond: Vec<String>,
}

impl Offered {
    pub fn of(files: Vec<ProposalFile>, chapters: &[SpecFile]) -> Self {
        let set = list_proposals(&files, &|path| chapters.iter().find(|file| file.path == path).map(|file| file.content.to_string()));
        Self { files, proposals: set.proposals.into_iter().map(Rc::new).collect(), beyond: set.beyond }
    }
}

fn small(l: L, words: impl Into<String>) -> El {
    text(words.into()).font(l.text.small).color(l.color.ink_3).wrap_anywhere()
}

fn words(kind: Kind) -> (&'static str, &'static str) {
    match kind {
        Kind::Change => ("Rewords this section", "Accept"),
        Kind::Add => ("Adds a section", "Add it"),
        Kind::Remove => ("Removes this section and what is beneath it", "Remove it"),
        Kind::NewChapter => ("Adds a chapter", "Add the chapter"),
        Kind::RemoveChapter => ("Removes this chapter", "Remove the chapter"),
    }
}

#[derive(Clone)]
struct Review {
    source: Source,
    id: String,
    proposal: Rc<Proposal>,
    at: usize,
}

impl Review {
    fn key(&self) -> (Source, String, String) {
        (self.source, self.id.clone(), self.proposal.key.clone())
    }

    fn removes(&self) -> bool {
        matches!(self.proposal.kind, Kind::Remove | Kind::RemoveChapter)
    }

    fn decide(&self, state: &mut AppState, tx: &mut Tx, decision: Option<ProposalDecision>, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
        match self.source {
            Source::Queued => store::decide_incoming(state, tx, &self.id, &self.proposal.key, decision, then),
            Source::Run => store::decide_proposal(state, tx, &self.id, &self.proposal.key, decision, then),
        }
    }

    fn send(&self, state: &mut AppState, tx: &mut Tx, event: Event) {
        let next = self.clone();
        match state.incoming_ui.reviews.entry(self.key()).or_default().on(&self.proposal, event) {
            Some(Effect::Accept(choices)) => {
                let options = ProposalApplyOptions { choices, consent_to_remove_edits: self.removes() };
                let then = move |state: &mut AppState, tx: &mut Tx, outcome| next.send(state, tx, Event::Applied(outcome));
                match self.source {
                    Source::Queued => store::accept_incoming(state, tx, &self.id, &self.proposal, options, then),
                    Source::Run => store::accept_proposal(state, tx, &self.id, &self.proposal, options, then),
                }
            }
            Some(Effect::Decline) => {
                self.decide(state, tx, Some(ProposalDecision::Declined), move |state, tx, decided| next.send(state, tx, Event::Declined(decided)))
            }
            None => {}
        }
    }

    fn button(&self, l: L, key: &str, label: &str, event: Event) -> kit::Button {
        let review = self.clone();
        kit::button(l, format!("proposal-{key}-{}", self.at), label).small().on_press(move |state, tx| review.send(state, tx, event.clone()))
    }

    fn accept(&self, l: L, overlaps: usize) -> El {
        let (kind, accept) = words(self.proposal.kind);
        let label = if overlaps == 0 { accept } else { "Choose what to keep" };
        let button = self.button(l, "accept", label, Event::Accept(overlaps)).primary().icon(&icons::CHECK);
        if !self.removes() {
            return button.el();
        }
        let review = self.clone();
        button
            .on_press(move |state, _| {
                let proposal = &review.proposal;
                let also = if proposal.edited { format!(", along with the changes you made since {}", review.source.since()) } else { String::new() };
                let next = review.clone();
                let then = store::unless_changed(state, &chapter_key_of(&proposal.path), move |state, tx| next.send(state, tx, Event::Accept(0)));
                let title = format!("{kind}: “{}”", proposal.title);
                state.ask(kit::Question::new(title, format!("The text is removed from {}{also}.", proposal.path), accept, then).danger())
            })
            .el()
    }

    fn overlap(&self, l: L, at: usize, of: usize, conflict: &sakuban_core::MergeConflict, chosen: Option<Option<MergeChoice>>) -> El {
        let theirs = format!("The {}’s", self.source.theirs());
        let side = |name: &str, value: &str, deleted: bool| {
            let shown = match (deleted, value) {
                (true, _) => "Deleted",
                (_, "") => "A blank line",
                _ => value,
            };
            col()
                .w_full()
                .gap(2.0)
                .child(text(name.to_owned()).font(l.text.tiny).color(l.color.ink_3).text_case(rune::TextCase::Uppercase))
                .child(text(shown.to_owned()).font(l.text.code).color(l.color.ink).wrap_anywhere().selectable(true))
        };
        let choices = chosen.map(|chosen| {
            let choice = |name: &str, key: &str, choice| {
                let button = self.button(l, &format!("choose-{at}-{key}"), name, Event::Choose(at, choice)).pressed(chosen == Some(choice));
                if chosen == Some(choice) { button.primary().el() } else { button.el() }
            };
            row()
                .role("group")
                .label(format!("What to keep in part {}", at + 1))
                .gap(4.0)
                .child(choice("Yours", "mine", MergeChoice::Mine))
                .child(choice(&theirs, "theirs", MergeChoice::Theirs))
                .child(choice("Both", "both", MergeChoice::Both))
        });
        kit::card(l)
            .key(format!("overlap-{at}"))
            .padding(8.0)
            .gap(6.0)
            .child(kit::label(l, format!("Overlapping part {} of {of}", at + 1)))
            .children(choices)
            .child(side("Yours", &conflict.mine, conflict.mine_deleted))
            .child(side(&theirs, &conflict.theirs, conflict.theirs_deleted))
    }

    fn edited(&self, merged: Option<&MergeResult>) -> Option<String> {
        let (since, theirs) = (self.source.since(), self.source.theirs());
        let rest = match merged {
            _ if !self.proposal.edited => return None,
            None => "Accepting removes your changes too.".into(),
            Some(MergeResult::Clean(_)) => {
                format!("Your changes are kept, and the {theirs}’s are merged around them: accepting writes the result below.")
            }
            Some(MergeResult::Conflicts(_)) => {
                format!("Your lines and the {theirs}’s overlap in the parts below; choose what to keep in each.")
            }
        };
        Some(format!("You have changed this text since {since}. {rest}"))
    }

    fn actions(&self, l: L, phase: &Phase, overlaps: usize) -> El {
        let said = |words: &str, ink| small(l, words).color(ink);
        let line = row().w_full().flex_wrap().center_y().gap(6.0);
        match phase {
            Phase::Reviewing => line
                .child(self.accept(l, overlaps))
                .child(self.button(l, "decline", "Decline", Event::Decline).icon(&icons::X).tip("Leave your text as it is and take this off the list").el()),
            Phase::Choosing(_, choices) => {
                let missing = choices.iter().any(Option::is_none);
                let tip = if missing { "Choose what to keep in each overlapping part first" } else { "Apply your choices" };
                line.child(self.button(l, "apply", "Apply the choices", Event::Apply).primary().icon(&icons::CHECK).disabled(missing).tip(tip).el())
                    .child(self.button(l, "back", "Back", Event::Back).el())
            }
            Phase::Stale | Phase::Refused => {
                let (words, ink) = if matches!(phase, Phase::Stale) {
                    ("The text changed while you were deciding, so nothing was applied. Look again to see it as it is now.", l.color.warn)
                } else {
                    ("That did not go through. The notice says why.", l.color.bad)
                };
                col()
                    .w_full()
                    .gap(6.0)
                    .items_start()
                    .child(said(words, ink))
                    .child(self.button(l, "review", "Look again", Event::Review).icon(&icons::UNDO_2).el())
            }
            Phase::Applying => line.child(said("Applying…", l.color.ink_3)),
            Phase::Declining => line.child(said("Declining…", l.color.ink_3)),
            Phase::Done => line.child(said("Applied.", l.color.ok)),
            Phase::Declined => line.child(said("Declined.", l.color.ink_3)),
        }
    }

    fn card(&self, l: L, state: &AppState, may: bool) -> El {
        let proposal = &self.proposal;
        let phase = match state.incoming_ui.reviews.get(&self.key()) {
            Some(Phase::Choosing(before, _)) if before != proposal => &Phase::Stale,
            Some(phase) => phase,
            None => &Phase::Reviewing,
        };
        let merged = (proposal.edited && proposal.kind == Kind::Change).then(|| merge(&proposal.base, &proposal.current, &proposal.proposed));
        let after = match &merged {
            Some(MergeResult::Clean(text)) => text,
            _ => &proposal.proposed,
        };
        let conflicts = match &merged {
            Some(MergeResult::Conflicts(conflicts)) => conflicts.as_slice(),
            _ => &[],
        };
        let title = match &proposal.section_id {
            Some(id) => {
                let reference = format!("{}#{id}", chapter_key_of(&proposal.path));
                text(proposal.title.clone())
                    .key(format!("proposal-open-{}", self.at))
                    .role("button")
                    .font(l.text.ui_strong)
                    .color(l.color.accent)
                    .truncate()
                    .focusable(true)
                    .help("Show this section in the document")
                    .on_press(move |state: &mut AppState, tx: &mut Tx| store::select(state, tx, Some(&reference), true))
            }
            None => text(proposal.title.clone()).font(l.text.ui_strong).color(l.color.ink).truncate(),
        };
        let chosen = |at: usize| match phase {
            Phase::Choosing(_, choices) if may => Some(choices.get(at).copied().flatten()),
            _ => None,
        };
        kit::card(l)
            .key(format!("proposal-{}", self.at))
            .padding(10.0)
            .gap(6.0)
            .child(col().w_full().min_w(0.0).child(title).child(small(l, format!("{} · {}", words(proposal.kind).0, proposal.path))))
            .children(self.edited(merged.as_ref()).map(|words| small(l, words).color(l.color.warn)))
            .child(text_diff(l, &format!("{}-{}", self.id, self.at), &proposal.current, after))
            .children(conflicts.iter().enumerate().map(|(at, conflict)| self.overlap(l, at, conflicts.len(), conflict, chosen(at))))
            .children(may.then(|| self.actions(l, phase, conflicts.len()).key(format!("phase-{}", phase.name()))))
    }

    fn declined(&self, l: L, may: bool) -> El {
        let review = self.clone();
        let reconsider =
            kit::button(l, format!("proposal-reconsider-{}", self.at), "Reconsider").small().quiet().icon(&icons::UNDO_2).on_press(move |state, tx| {
                let key = review.key();
                review.decide(state, tx, None, move |state, _, decided| {
                    if decided {
                        state.incoming_ui.reviews.remove(&key);
                    }
                })
            });
        let words = format!("{} · {}", self.proposal.title, words(self.proposal.kind).0.to_lowercase());
        row()
            .w_full()
            .min_w(0.0)
            .center_y()
            .gap(8.0)
            .child(text(words).font(l.text.small).color(l.color.ink_2).truncate().grow(1.0).shrink().min_w(0.0))
            .children(may.then(|| reconsider.el()))
    }
}

pub fn proposal_list(l: L, state: &AppState, (source, id): (Source, &str), offered: &Offered, decisions: &BTreeMap<String, ProposalDecision>, may: bool) -> El {
    let review = |(at, proposal): (usize, &Rc<Proposal>)| Review { source, id: id.into(), proposal: proposal.clone(), at };
    let in_state = |decision: Option<ProposalDecision>| {
        offered.proposals.iter().enumerate().filter(move |(_, proposal)| decisions.get(&proposal.key).copied() == decision).map(review).collect::<Vec<_>>()
    };
    let (open, declined) = (in_state(None), in_state(Some(ProposalDecision::Declined)));
    let accepted = decisions.values().filter(|decision| **decision == ProposalDecision::Accepted).count();
    let scope = format!("proposals-{}", super::path_key(id));
    let nothing = open.is_empty().then(|| {
        let mut words = if offered.proposals.is_empty() && offered.beyond.is_empty() && accepted == 0 {
            format!("Your specification already says everything this {} proposed.", source.theirs())
        } else {
            "Nothing is waiting for a decision.".into()
        };
        if accepted > 0 {
            words.push_str(&format!(" {} accepted.", store::plural(accepted, "proposal")));
        }
        small(l, words).color(l.color.ink_2)
    });
    let beyond = (!offered.beyond.is_empty()).then(|| {
        let shown = match source {
            Source::Queued => "The whole files are compared below.".into(),
            Source::Run => format!("The file diff below shows them in {}.", offered.beyond.join(", ")),
        };
        small(
            l,
            format!(
                "Some changes cannot be taken a section at a time: front matter or opening text, sections that were moved, or a chapter you no longer have. {shown}"
            ),
        )
        .color(l.color.ink_2)
    });
    let whole = offered.beyond.iter().filter(|_| source == Source::Queued).filter_map(|path| {
        let file = offered.files.iter().find(|file| file.path == *path)?;
        let body = || text_diff(l, &format!("{id}-{path}"), file.base.as_deref().unwrap_or_default(), file.proposed.as_deref().unwrap_or_default());
        Some(kit::card(l).key(format!("whole-{}", super::path_key(path))).padding(8.0).child(kit::collapsible(
            l,
            state,
            &format!("{scope}-whole"),
            path,
            false,
            Vec::new(),
            body,
        )))
    });
    let count = declined.len();
    let declined = (count > 0).then(|| {
        let body = || col().w_full().children(declined.iter().map(|review| review.declined(l, may)));
        kit::collapsible(l, state, &format!("{scope}-declined"), &format!("{} declined", store::plural(count, "proposal")), false, Vec::new(), body)
    });
    col()
        .key(scope.clone())
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(small(l, source.note()))
        .children(nothing)
        .children(open.iter().map(|review| review.card(l, state, may)))
        .children(beyond)
        .children(whole)
        .children(declined)
}
