use rune::machine::{Attempt, Effects, Seq};
use sakuban_core::split_ref;

use super::files::Renames;
use super::section_draft::{SectionDraft, title_text};
use crate::state::{Layout, View};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Editing {
    Section { reference: String },
    FirstCard,
    Chapter { key: String, base_hash: String },
}

impl Editing {
    pub(crate) fn chapter_key(&self) -> Option<String> {
        match self {
            Self::Section { reference } => Some(split_ref(reference).0),
            Self::Chapter { key, .. } => Some(key.clone()),
            Self::FirstCard => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Kept {
    #[default]
    Nowhere,
    InPlace(String),
    Apart(String),
}

impl Kept {
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::Nowhere => None,
            Self::InPlace(id) | Self::Apart(id) => Some(id),
        }
    }

    pub fn is_apart(&self) -> bool {
        matches!(self, Self::Apart(_))
    }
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SavePlace {
    Own,
    NewChapter,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditEvent {
    Title(String),
    Body(String),
    Save,
    SaveAsChapter,
    Leave(Destination),
    Escape,
    Discard,
    Keep,
    Close,
    Answered { attempt: Attempt, outcome: SaveOutcome },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EditEffect {
    Save { attempt: Attempt, draft: SectionDraft, place: SavePlace },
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
    source: String,
    kept: Kept,
    recovery_paths: Vec<String>,
}

impl EditSession {
    pub fn new(what: Editing, opened: SectionDraft, seq: Seq) -> Self {
        Self {
            what,
            draft: opened.clone(),
            opened,
            phase: EditPhase::Writing(Writing::Open),
            seq,
            source: String::new(),
            kept: Kept::Nowhere,
            recovery_paths: Vec::new(),
        }
    }

    pub(crate) fn written_from(self, source: String) -> Self {
        Self { source, ..self }
    }

    pub(crate) fn with_kept(self, draft: SectionDraft, kept: Kept) -> Self {
        Self { draft, kept, ..self }
    }

    pub(crate) fn last_change(&self) -> usize {
        let same = self.draft.body.chars().rev().zip(self.opened.body.chars().rev()).take_while(|(now, before)| now == before);
        self.draft.body.len() - same.map(|(char, _)| char.len_utf8()).sum::<usize>()
    }

    pub(crate) fn kept(&self) -> &Kept {
        &self.kept
    }

    pub(crate) fn source(&self) -> &str {
        &self.source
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

    pub fn seq(&self) -> Seq {
        self.seq
    }

    pub(crate) fn follow(&mut self, renames: &Renames) {
        if let Editing::Section { reference } = &mut self.what
            && let Some(now) = renames.get(reference)
        {
            reference.clone_from(now);
        }
    }

    pub(crate) fn remember_save(state: &mut crate::state::AppState, draft: &SectionDraft, place: SavePlace) {
        if !state.capabilities.browser_files {
            return;
        }
        let Some(session) = state.editing.as_ref() else { return };
        let path = match (session.what(), place) {
            (Editing::FirstCard, _) | (Editing::Section { .. }, SavePlace::NewChapter) => {
                super::chapters::suggest_chapter_path(state, &title_text(&draft.title))
            }
            (Editing::Chapter { key, .. }, SavePlace::NewChapter) => format!("{key}.md"),
            (what, SavePlace::Own) => {
                let Some(chapter) = what.chapter_key().and_then(|key| state.spec.chapter(&key)) else { return };
                chapter.path.clone()
            }
        };
        if let Some(session) = state.editing.as_mut()
            && !session.recovery_paths.contains(&path)
        {
            session.recovery_paths.push(path);
        }
    }

    pub(crate) fn discard_recovery(&mut self, backend: &dyn crate::Backend, opening: crate::Opening) {
        for path in self.recovery_paths.drain(..) {
            backend.host(crate::HostRequest::DiscardDraft { opening, draft: crate::DraftCopy::OfSave { path } });
        }
    }

    pub fn on(&mut self, event: EditEvent) -> Effects<EditEffect> {
        let (changed, untitled) = (self.has_unsaved_text(), self.is_untitled());
        match (&mut self.phase, event) {
            (EditPhase::Closed, _) => Effects::none(),
            (_, EditEvent::Close) => self.close(None),
            (EditPhase::Saving { destination, .. }, EditEvent::Leave(elsewhere)) => {
                *destination = Some(elsewhere);
                Effects::none()
            }
            (EditPhase::Saving { attempt, destination }, EditEvent::Answered { attempt: answered, outcome }) if *attempt == answered => match outcome {
                SaveOutcome::Saved => {
                    let destination = destination.take();
                    self.close(destination)
                }
                SaveOutcome::Refused(reason) => self.write(Writing::Refused(reason)),
            },
            (EditPhase::Saving { .. }, _) | (_, EditEvent::Answered { .. }) => Effects::none(),
            (EditPhase::Writing(_), EditEvent::Title(title)) => {
                self.draft.title = title;
                self.write(Writing::Open)
            }
            (EditPhase::Writing(_), EditEvent::Body(body)) => {
                self.draft.body = body;
                self.write(Writing::Open)
            }
            (EditPhase::Writing(Writing::ConfirmingDiscard), EditEvent::Escape | EditEvent::Discard) => self.close(None),
            (EditPhase::Writing(Writing::ConfirmingDiscard), EditEvent::Keep) => self.write(Writing::Open),
            (EditPhase::Writing(_), EditEvent::Keep) => Effects::none(),
            (EditPhase::Writing(_), EditEvent::Escape | EditEvent::Discard) if changed => self.write(Writing::ConfirmingDiscard),
            (EditPhase::Writing(_), EditEvent::Escape | EditEvent::Discard) => self.close(None),
            (EditPhase::Writing(_), EditEvent::Save | EditEvent::SaveAsChapter) if untitled => self.write(Writing::Untitled),
            (EditPhase::Writing(_), EditEvent::Save) if changed => self.save(SavePlace::Own, None),
            (EditPhase::Writing(_), EditEvent::SaveAsChapter) => self.save(SavePlace::NewChapter, None),
            (EditPhase::Writing(_), EditEvent::Save) => self.close(None),
            (EditPhase::Writing(_), EditEvent::Leave(destination)) if !changed => self.close(Some(destination)),
            (EditPhase::Writing(_), EditEvent::Leave(_)) if untitled => self.write(Writing::Untitled),
            (EditPhase::Writing(_), EditEvent::Leave(destination)) => self.save(SavePlace::Own, Some(destination)),
        }
    }

    fn is_untitled(&self) -> bool {
        !matches!(self.what, Editing::Chapter { .. }) && title_text(&self.draft.title).is_empty()
    }

    fn write(&mut self, writing: Writing) -> Effects<EditEffect> {
        self.phase = EditPhase::Writing(writing);
        Effects::none()
    }

    fn save(&mut self, place: SavePlace, destination: Option<Destination>) -> Effects<EditEffect> {
        let attempt = self.seq.next();
        self.phase = EditPhase::Saving { attempt, destination };
        Effects::one(EditEffect::Save { attempt, draft: self.draft.clone(), place })
    }

    fn close(&mut self, destination: Option<Destination>) -> Effects<EditEffect> {
        self.phase = EditPhase::Closed;
        let mut effects = Effects::one(EditEffect::Ended);
        if let Some(destination) = destination {
            effects.push(EditEffect::Depart(destination));
        }
        effects
    }
}

pub fn has_unsaved_text(state: &crate::state::AppState) -> bool {
    state.editing.as_ref().is_some_and(EditSession::has_unsaved_text)
}
