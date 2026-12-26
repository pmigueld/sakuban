use super::*;
use rune::TextStyle;
use sakuban_core::{
    MergeChoice, MergeConflict, MergeResult, Proposal, ProposalDecision, ProposalFile, ProposalKind as Kind, Run, SpecWorkspace, chapter_key_of,
    list_proposals, merge,
};
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::Arc;
use store::{ProposalApplyOptions, ProposalApplyOutcome as Outcome, Shown};

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Source {
    Run(String),
    Queued(String),
}

#[derive(Clone, Copy)]
pub struct Words {
    pub since: &'static str,
    pub theirs: &'static str,
}

impl Source {
    pub const fn words(&self) -> Words {
        match self {
            Self::Run(_) => Words { since: "the run started", theirs: "run" },
            Self::Queued(_) => Words { since: "it was queued", theirs: "change" },
        }
    }
}

pub type Reviews = BTreeMap<(Source, String), Phase>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Reviewing,
    Choosing {
        proposal: Rc<Proposal>,
        choices: Vec<Option<MergeChoice>>,
    },
    Applying,
    Declining,
    Stale,
    Refused,
    Done,
    Declined,
}

#[derive(Clone, Debug)]
pub enum Event {
    Accept { proposal: Rc<Proposal>, parts: usize },
    Choose(usize, MergeChoice),
    Apply,
    Back,
    Decline,
    Applied(Outcome),
    DeclineSaved(bool),
    Refresh(Rc<Proposal>),
    Review,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Effect {
    Accept(Option<Vec<MergeChoice>>),
    Decline,
}

impl Phase {
    pub fn on(&mut self, event: Event) -> Option<Effect> {
        let (next, effect) = match (&mut *self, event) {
            (Self::Reviewing, Event::Accept { parts: 0, .. }) => (Self::Applying, Some(Effect::Accept(None))),
            (Self::Reviewing, Event::Accept { proposal, parts }) => (Self::Choosing { proposal, choices: vec![None; parts] }, None),
            (Self::Reviewing, Event::Decline) => (Self::Declining, Some(Effect::Decline)),
            (Self::Choosing { choices, .. }, Event::Choose(at, choice)) => {
                if let Some(slot) = choices.get_mut(at) {
                    *slot = Some(choice);
                }
                return None;
            }
            (Self::Choosing { choices, .. }, Event::Apply) => {
                let chosen = choices.iter().copied().collect::<Option<Vec<_>>>()?;
                (Self::Applying, Some(Effect::Accept(Some(chosen))))
            }
            (Self::Choosing { proposal, .. }, Event::Refresh(now)) if *proposal != now => (Self::Stale, None),
            (Self::Choosing { .. }, Event::Back) | (Self::Stale | Self::Refused, Event::Review) => (Self::Reviewing, None),
            (Self::Applying, Event::Applied(Outcome::Applied)) => (Self::Done, None),
            (Self::Applying, Event::Applied(Outcome::Stale)) => (Self::Stale, None),
            (Self::Applying, Event::Applied(Outcome::Refused)) | (Self::Declining, Event::DeclineSaved(false)) => (Self::Refused, None),
            (Self::Declining, Event::DeclineSaved(true)) => (Self::Declined, None),
            _ => return None,
        };
        *self = next;
        effect
    }

    const fn is_waiting(&self) -> bool {
        matches!(self, Self::Applying | Self::Declining)
    }
}

pub struct Offer {
    pub proposal: Rc<Proposal>,
    merged: Option<String>,
    conflicts: Vec<MergeConflict>,
}

impl Offer {
    pub fn new(proposal: Proposal) -> Self {
        let (merged, conflicts) = if proposal.edited && proposal.kind == Kind::Change {
            match merge(&proposal.base, &proposal.current, &proposal.proposed) {
                MergeResult::Clean(text) => (Some(text), Vec::new()),
                MergeResult::Conflicts(conflicts) => (None, conflicts),
            }
        } else {
            (None, Vec::new())
        };
        Self { proposal: Rc::new(proposal), merged, conflicts }
    }
}

#[derive(Default)]
pub(super) struct Offers {
    read: Option<(usize, usize, Arc<SpecWorkspace>)>,
    list: Vec<Rc<Offer>>,
    beyond: Vec<String>,
}

impl Offers {
    pub fn forget(&mut self) {
        *self = Self::default();
    }
}

pub(super) fn follow(s: &mut AppState, id: &str) -> bool {
    let Some(files) = detail::proposed(s) else { return false };
    let read = (files.as_ptr() as usize, files.len());
    if s.margin_ui.detail.offers.read.as_ref().is_some_and(|(at, len, spec)| (*at, *len) == read && Arc::ptr_eq(spec, &s.spec)) {
        return false;
    }
    let set = list_proposals(files, &|path| s.files.iter().find(|f| f.path == path).map(|f| f.content.to_string()));
    let list: Vec<_> = set.proposals.into_iter().map(|p| Rc::new(Offer::new(p))).collect();
    refresh(&mut s.margin_ui.reviews, &Source::Run(id.into()), &list);
    s.margin_ui.detail.offers = Offers { read: Some((read.0, read.1, s.spec.clone())), list, beyond: set.beyond };
    true
}

pub fn refresh(reviews: &mut Reviews, source: &Source, offers: &[Rc<Offer>]) {
    for offer in offers {
        if let Some(phase) = reviews.get_mut(&(source.clone(), offer.proposal.key.clone())) {
            phase.on(Event::Refresh(offer.proposal.clone()));
        }
    }
}

#[derive(Clone)]
pub struct Review {
    pub source: Source,
    pub offer: Rc<Offer>,
    pub at: usize,
}

const fn kind_words(kind: Kind) -> (&'static str, &'static str) {
    match kind {
        Kind::Change => ("Rewords this section", "Accept"),
        Kind::Add => ("Adds a section", "Add it"),
        Kind::Remove => ("Removes this section and what is beneath it", "Remove it"),
        Kind::NewChapter => ("Adds a chapter", "Add the chapter"),
        Kind::RemoveChapter => ("Removes this chapter", "Remove the chapter"),
    }
}

impl Review {
    fn slot(&self) -> (Source, String) {
        (self.source.clone(), self.offer.proposal.key.clone())
    }

    fn removes(&self) -> bool {
        matches!(self.offer.proposal.kind, Kind::Remove | Kind::RemoveChapter)
    }

    fn decide(&self, s: &mut AppState, t: &mut Tx, decision: Option<ProposalDecision>, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
        let key = &self.offer.proposal.key;
        match &self.source {
            Source::Run(id) => store::decide_proposal(s, t, id, key, decision, then),
            Source::Queued(id) => store::decide_incoming(s, t, id, key, decision, then),
        }
    }

    fn send(&self, s: &mut AppState, t: &mut Tx, event: Event) {
        let next = self.clone();
        match s.margin_ui.reviews.entry(self.slot()).or_default().on(event) {
            Some(Effect::Accept(choices)) => {
                let options = ProposalApplyOptions { choices, consent_to_remove_edits: self.removes() };
                let then = move |s: &mut AppState, t: &mut Tx, outcome| next.send(s, t, Event::Applied(outcome));
                match &self.source {
                    Source::Run(id) => store::accept_proposal(s, t, id, &self.offer.proposal, options, then),
                    Source::Queued(id) => store::accept_incoming(s, t, id, &self.offer.proposal, options, then),
                }
            }
            Some(Effect::Decline) => self.decide(s, t, Some(ProposalDecision::Declined), move |s, t, saved| next.send(s, t, Event::DeclineSaved(saved))),
            None => {}
        }
    }

    fn reconsider(&self, s: &mut AppState, t: &mut Tx) {
        let slot = self.slot();
        self.decide(s, t, None, move |s, _, saved| {
            if saved {
                s.margin_ui.reviews.remove(&slot);
            }
        });
    }

    fn accepted(&self) -> Event {
        Event::Accept { proposal: self.offer.proposal.clone(), parts: self.offer.conflicts.len() }
    }

    fn ask(&self, s: &mut AppState) {
        let p = &self.offer.proposal;
        let (kind, accept) = kind_words(p.kind);
        let since = self.source.words().since;
        let edits = if p.edited { format!(", along with the changes you made since {since}") } else { String::new() };
        let review = self.clone();
        let then = store::unless_changed(s, &chapter_key_of(&p.path), move |s, t| review.send(s, t, review.accepted()));
        s.ask(kit::Question::new(format!("{kind}: “{}”", p.title), format!("The text is removed from {}{edits}.", p.path), accept, then).danger());
    }

    fn button(&self, l: L, key: &str, label: &str, event: Event) -> kit::Button {
        let review = self.clone();
        kit::button(l, format!("proposal-{key}-{}", self.at), label).small().on_press(move |s, t| review.send(s, t, event.clone()))
    }

    fn conflict(&self, l: L, at: usize, phase: &Phase, may: bool) -> El {
        let c = &self.offer.conflicts[at];
        let theirs = format!("The {}’s", self.source.words().theirs);
        let mut head = pair().flex_wrap().child(kit::label(l, format!("Overlapping part {} of {}", at + 1, self.offer.conflicts.len())).grow(1.));
        if let Phase::Choosing { choices, .. } = phase
            && may
        {
            let options = [("mine", "Yours", MergeChoice::Mine), ("theirs", theirs.as_str(), MergeChoice::Theirs), ("both", "Both", MergeChoice::Both)];
            head = head.child(row().role("group").label(format!("What to keep in part {}", at + 1)).gap(4.).children(options.map(|(key, label, choice)| {
                let on = choices.get(at) == Some(&Some(choice));
                let button = self.button(l, &format!("{key}-{at}"), label, Event::Choose(at, choice)).pressed(on);
                if on { button.primary() } else { button }.el()
            })));
        }
        let side = |key: &str, name: &str, words: &str, deleted: bool| {
            let shown = if deleted {
                "Deleted"
            } else if words.is_empty() {
                "A blank line"
            } else {
                words
            };
            col().w_full().gap(2.).child(text(name.to_owned()).font(l.text.label).color(l.color.ink_3).text_case(rune::TextCase::Uppercase)).child(long::mono(
                l,
                &format!("proposal-{key}-{}-{at}", self.at),
                shown,
            ))
        };
        kit::card(l).padding(8.).gap(6.).child(head).child(side("yours", "Yours", &c.mine, c.mine_deleted)).child(side(
            "other",
            &theirs,
            &c.theirs,
            c.theirs_deleted,
        ))
    }

    fn warning(&self) -> Option<String> {
        let p = &self.offer.proposal;
        let Words { since, theirs } = self.source.words();
        let end = if p.kind != Kind::Change {
            "Accepting removes your changes too.".into()
        } else if self.offer.merged.is_some() {
            format!("Your changes are kept, and the {theirs}’s are merged around them: accepting writes the result below.")
        } else {
            format!("Your lines and the {theirs}’s overlap in the parts below; choose what to keep in each.")
        };
        p.edited.then(|| format!("You have changed this text since {since}. {end}"))
    }

    fn controls(&self, l: L, phase: &Phase) -> El {
        use kit::icons;
        let (_, accept) = kind_words(self.offer.proposal.kind);
        let busy = |key: &str, label: &str| self.button(l, key, label, Event::Review).disabled(true);
        let line = pair().flex_wrap();
        match phase {
            Phase::Reviewing => {
                let label = if self.offer.conflicts.is_empty() { accept } else { "Choose what to keep" };
                let mut button = self.button(l, "accept", label, self.accepted()).primary().icon(&icons::CHECK);
                if self.removes() {
                    let review = self.clone();
                    button = button.on_press(move |s, _| review.ask(s));
                }
                line.child(button.el())
                    .child(self.button(l, "decline", "Decline", Event::Decline).icon(&icons::X).tip("Leave your text as it is and take this off the list").el())
            }
            Phase::Choosing { choices, .. } => {
                let ready = choices.iter().all(Option::is_some);
                line.child(
                    self.button(l, "apply", "Apply the choices", Event::Apply)
                        .icon(&icons::CHECK)
                        .tip(if ready { "Apply your choices" } else { "Choose what to keep in each overlapping part first" })
                        .disabled(!ready)
                        .primary()
                        .el(),
                )
                .child(self.button(l, "back", "Back", Event::Back).el())
            }
            Phase::Applying => line.child(busy("accept", "Applying…").primary().el()),
            Phase::Declining => line.child(busy("decline", "Declining…").el()),
            Phase::Stale | Phase::Refused => {
                let (words, ink) = if *phase == Phase::Stale {
                    ("The text changed while you were deciding, so nothing was applied. Look again to see it as it is now.", l.color.warn)
                } else {
                    ("That did not go through. The notice says why.", l.color.bad)
                };
                line.child(note(l, words).color(ink)).child(self.button(l, "review", "Look again", Event::Review).icon(&icons::UNDO_2).el())
            }
            Phase::Done => note(l, "Applied.").color(l.color.ok),
            Phase::Declined => note(l, "Declined."),
        }
    }

    pub fn card(&self, l: L, s: &AppState, may: bool) -> El {
        let p = &self.offer.proposal;
        let phase = s.margin_ui.reviews.get(&self.slot()).unwrap_or(&Phase::Reviewing);
        let title = match &p.section_id {
            Some(id) => {
                let reference = format!("{}#{id}", chapter_key_of(&p.path));
                wikilink(l, &format!("proposal-open-{}", self.at), &p.title)
                    .help("Show this section in the document")
                    .on_press(move |s: &mut AppState, t: &mut Tx| store::select(s, t, Some(&reference), true))
            }
            None => text(&p.title).font(TextStyle { weight: 500., ..l.text.ui }).color(l.color.ink).truncate(),
        };
        let after = self.offer.merged.as_ref().unwrap_or(&p.proposed);
        kit::card(l)
            .key(format!("proposal-{}", self.at))
            .role("article")
            .label(&p.title)
            .padding(10.)
            .gap(8.)
            .child(col().w_full().child(title).child(note(l, format!("{} · {}", kind_words(p.kind).0, p.path))))
            .children(self.warning().map(|words| note(l, words).color(l.color.warn)))
            .child(long::diff(l, &format!("proposal-diff-{}", self.at), &p.current, after))
            .children((0..self.offer.conflicts.len()).map(|at| self.conflict(l, at, phase, may)))
            .children(may.then(|| self.controls(l, phase)))
    }
}

pub(super) fn body(l: L, s: &AppState, r: &Run, shown: Shown<Vec<ProposalFile>>, may: bool) -> El {
    let c = &l.color;
    let mut out = col().w_full().gap(10.);
    match shown {
        Shown::Loading => return out.child(note(l, "Reading what the run proposes…")),
        Shown::Failed { error, data: None } => return out.child(note(l, error).color(c.bad)),
        Shown::Failed { error, .. } => out = out.child(note(l, format!("The run’s proposals could not be read again: {error}")).color(c.warn)),
        _ => {}
    }
    let offers = &s.margin_ui.detail.offers;
    let source = Source::Run(r.id.clone());
    let reviews = offers.list.iter().enumerate().map(|(at, offer)| Review { source: source.clone(), offer: offer.clone(), at });
    let decision = |review: &Review| r.proposal_decisions.get(&review.offer.proposal.key);
    let open: Vec<_> = reviews.clone().filter(|review| decision(review).is_none()).collect();
    let declined: Vec<_> = reviews.filter(|review| decision(review) == Some(&ProposalDecision::Declined)).collect();
    let accepted = r.proposal_decisions.values().filter(|d| **d == ProposalDecision::Accepted).count();
    out = out.child(note(
        l,
        "This run edited the specification in its worktree. Each edit is offered here on its own and compared with your text as it is now. Nothing becomes part of your specification unless you accept it.",
    ));
    if open.is_empty() {
        let said = if offers.list.is_empty() && offers.beyond.is_empty() && accepted == 0 {
            "Your specification already says everything this run proposed."
        } else {
            "Nothing is waiting for a decision."
        };
        let count = if accepted > 0 { format!(" {} accepted.", store::plural(accepted, "proposal")) } else { String::new() };
        out = out.child(kit::value(l, format!("{said}{count}")).color(c.ink_2));
    }
    out = out.children(open.iter().map(|review| review.card(l, s, may)));
    if !offers.beyond.is_empty() {
        let words = format!(
            "Some changes cannot be taken a section at a time: front matter or opening text, sections that were moved, or a chapter you no longer have. The file diff below shows them in {}.",
            offers.beyond.join(", ")
        );
        out = out.child(boxed(l, note(l, words).color(c.ink_2)));
    }
    if !declined.is_empty() {
        let fold = format!("proposals-declined-{}", key_of(&r.id));
        let shown = s.is_unfolded(&fold, false);
        let title = format!("{} declined", store::plural(declined.len(), "proposal"));
        out = out.child(
            row().child(kit::button(l, "proposal-declined", title).small().quiet().on_press(move |s, _| s.set_unfolded(&fold, !shown)).el().expanded(shown)),
        );
        if shown {
            out = out.children(declined.into_iter().map(|review| {
                let p = &review.offer.proposal;
                let words = format!("{} · {}", p.title, kind_words(p.kind).0.to_lowercase());
                let key = format!("proposal-reconsider-{}", review.at);
                pair().child(line(words).font(l.text.small)).children(
                    may.then(|| kit::button(l, key, "Reconsider").icon(&kit::icons::UNDO_2).small().quiet().on_press(move |s, t| review.reconsider(s, t)).el()),
                )
            }));
        }
    }
    out
}

pub(super) fn settle(reviews: &mut Reviews) {
    reviews.retain(|(source, _), phase| matches!(source, Source::Queued(_)) || phase.is_waiting());
}
