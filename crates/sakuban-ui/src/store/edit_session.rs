use rune::machine::{Attempt, Effects, Seq};

use super::section_draft::SectionDraft;
use crate::state::{Layout, View};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Editing {
    Section { reference: String },
    FirstCard,
    Chapter { key: String, base_hash: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SaveOutcome {
    Saved,
    Refused(Option<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Destination {
    Section { reference: Option<String>, scroll: bool },
    Edit { reference: String },
    Chapter { key: String },
    View(View),
    Layout(Layout),
    Run { id: String },
    Rest,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Writing {
    Open,
    Untitled,
    Refused(Option<String>),
    ConfirmingDiscard,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditPhase {
    Writing(Writing),
    Saving { attempt: Attempt, destination: Option<Destination> },
    Closed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditEvent {
    Title(String),
    Body(String),
    Save,
    Leave(Destination),
    Escape,
    Discard,
    Keep,
    Close,
    Answered { attempt: Attempt, outcome: SaveOutcome },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditEffect {
    Save { attempt: Attempt, draft: SectionDraft },
    Ended,
    Depart(Destination),
}

#[derive(Clone, Debug)]
pub struct EditSession {
    what: Editing,
    opened: SectionDraft,
    draft: SectionDraft,
    phase: EditPhase,
    seq: Seq,
}

impl EditSession {
    pub fn new(what: Editing, opened: SectionDraft, seq: Seq) -> Self {
        Self { what, draft: opened.clone(), opened, phase: EditPhase::Writing(Writing::Open), seq }
    }

    pub fn what(&self) -> &Editing {
        &self.what
    }

    pub fn draft(&self) -> &SectionDraft {
        &self.draft
    }

    pub fn phase(&self) -> &EditPhase {
        &self.phase
    }

    pub fn is_saving(&self) -> bool {
        matches!(self.phase, EditPhase::Saving { .. })
    }

    pub fn asks_to_discard(&self) -> bool {
        matches!(self.phase, EditPhase::Writing(Writing::ConfirmingDiscard))
    }

    pub fn wants_a_title(&self) -> bool {
        matches!(self.phase, EditPhase::Writing(Writing::Untitled))
    }

    pub fn refusal(&self) -> Option<&str> {
        match &self.phase {
            EditPhase::Writing(Writing::Refused(reason)) => Some(reason.as_deref().unwrap_or("Your text is still here.")),
            _ => None,
        }
    }

    pub fn has_unsaved_text(&self) -> bool {
        self.phase != EditPhase::Closed && self.draft != self.opened
    }

    pub fn on(&mut self, _event: EditEvent) -> Effects<EditEffect> {
        todo!()
    }
}

pub fn has_unsaved_text(state: &crate::state::AppState) -> bool {
    state.editing.as_ref().is_some_and(EditSession::has_unsaved_text)
}
