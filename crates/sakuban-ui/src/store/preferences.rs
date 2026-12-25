use rune::Tx;
use sakuban_core::RunScope;

use crate::backend::{Backend, HostRequest};
use crate::state::{AppState, Layout};

pub const LAYOUT: &str = "sakuban_layout";
pub const CONTENTS_OPEN: &str = "sakuban_contents_open";
pub const MARGIN_OPEN: &str = "sakuban_margin_open";
pub const SCOPE: &str = "sakuban_scope";
pub const READ_ONLY: &str = "sakuban_read_only";
pub const RUN_TARGETS: &str = "sakuban_run_targets";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kept {
    pub layout: Layout,
    pub contents_open: bool,
    pub margin_open: bool,
    pub scope: RunScope,
    pub read_only: bool,
}

impl Kept {
    pub fn read(backend: &dyn Backend) -> Self {
        let flag = |key: &str, fallback: bool| backend.preference(key).map_or(fallback, |value| value == "true");
        Self {
            layout: if backend.preference(LAYOUT).as_deref() == Some("page") { Layout::Page } else { Layout::Columns },
            contents_open: flag(CONTENTS_OPEN, true),
            margin_open: flag(MARGIN_OPEN, true),
            scope: if backend.preference(SCOPE).as_deref() == Some("chain") { RunScope::Chain } else { RunScope::Slice },
            read_only: flag(READ_ONLY, false),
        }
    }
}

pub fn keep(state: &AppState, _tx: &mut Tx, key: &str, value: impl Into<String>) {
    state.backend.host(HostRequest::StorePreference { key: key.into(), value: value.into() });
}
