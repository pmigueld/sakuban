use std::collections::BTreeMap;

use sakuban_core::{ApiError, ApiResult};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Leftover {
    pub document: String,
    pub path: String,
    pub content: String,
    pub base_hash: Option<String>,
}

pub fn to_store(leftovers: &[Leftover]) -> String {
    serde_json::to_string(leftovers).unwrap_or_default()
}

pub fn from_store(text: &str) -> Vec<Leftover> {
    serde_json::from_str(text).unwrap_or_default()
}

const BROKEN_BY_LEAVING_MS: f64 = 5000.0;

#[derive(Default)]
pub struct Unfinished {
    saves: BTreeMap<u64, Save>,
}

struct Save {
    leftover: Leftover,
    state: SaveState,
}

enum SaveState {
    Pending,
    Failed(f64),
    Recover,
}

impl Unfinished {
    pub fn begin(&mut self, ticket: u64, leftover: Leftover) {
        self.saves.retain(|_, save| {
            matches!(save.state, SaveState::Pending) || (&save.leftover.document, &save.leftover.path) != (&leftover.document, &leftover.path)
        });
        self.saves.insert(ticket, Save { leftover, state: SaveState::Pending });
    }

    pub fn discard(&mut self, document: &str, path: &str) {
        self.saves.retain(|_, save| matches!(save.state, SaveState::Pending) || save.leftover.document != document || save.leftover.path != path);
    }

    pub fn answered(&mut self, ticket: u64, result: &ApiResult, leaving: bool, now_ms: f64) {
        match result {
            Err(_) if leaving => self.fail(ticket, SaveState::Recover),
            Err(ApiError::Failed(_)) => self.fail(ticket, SaveState::Failed(now_ms)),
            _ => {
                self.saves.remove(&ticket);
            }
        }
    }

    fn fail(&mut self, ticket: u64, state: SaveState) {
        if let Some(save) = self.saves.get_mut(&ticket) {
            save.state = state;
        }
    }

    pub fn at(&self, now_ms: f64) -> Vec<Leftover> {
        self.saves
            .values()
            .filter(|save| !matches!(save.state, SaveState::Failed(at) if now_ms - at >= BROKEN_BY_LEAVING_MS))
            .map(|save| save.leftover.clone())
            .collect()
    }
}
