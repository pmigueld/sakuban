mod chapters;
pub mod derived;
pub mod edit_queue;
pub mod edit_session;
mod editing;
pub(crate) mod files;
pub mod format;
pub(crate) mod glance;
pub mod history;
pub mod isolation;
mod kept_draft;
pub mod legacy;
mod notices;
pub(crate) mod opening;
pub(crate) mod pictures;
pub mod preferences;
mod proposals;
pub mod resource;
mod run_actions;
pub mod runs;
pub mod section_draft;
mod sections;
mod selection;
pub mod session;
mod sync;
mod writing;

pub use chapters::*;
pub use edit_session::{Destination, EditEvent, EditSession, Editing, SaveOutcome, has_unsaved_text};
pub use editing::*;
pub use format::*;
pub use isolation::*;
pub(crate) use kept_draft::offer as offer_kept_draft;
pub use kept_draft::{KeptDraft, UnsavedDraft, unsaved_draft};
pub use notices::*;
pub(crate) use opening::leave_when_saved;
pub use opening::open_another;
pub use proposals::*;
pub use resource::{Resource, Shown, follow_resource, refresh_resource};
pub use run_actions::*;
pub use runs::*;
pub use section_draft::SectionDraft;
pub use sections::*;
pub use selection::*;
pub use sync::*;

use rune::Tx;

use crate::state::AppState;

pub fn done<T>(_state: &mut AppState, _tx: &mut Tx, _answer: T) {}
