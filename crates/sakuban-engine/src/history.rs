use sakuban_core::{Commit, RepositoryState, SectionVersion};

use crate::Fallible;
use crate::context::Context;

pub fn chapter_history(_ctx: &Context, _path: Option<&str>) -> Fallible<Vec<Commit>> {
    todo!()
}

pub fn section_history(_ctx: &Context, _reference: &str) -> Fallible<Vec<SectionVersion>> {
    todo!()
}

pub fn checkpoint(_ctx: &Context, _message: &str, _read_state: impl FnOnce() -> Fallible<RepositoryState>) -> Fallible<(Commit, RepositoryState)> {
    todo!()
}
