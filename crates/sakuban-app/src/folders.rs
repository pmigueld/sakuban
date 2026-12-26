use std::mem::take;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use sakuban_ui::Opening;

use crate::project::Project;
use crate::workers::Workers;

#[derive(Clone)]
pub(crate) struct Current {
    pub opening: Opening,
    pub root: PathBuf,
    pub name: String,
    pub project: Arc<dyn Project>,
    pub workers: Arc<Workers>,
    pub standing_by: Arc<AtomicBool>,
}

impl Current {
    pub fn close(&self) {
        self.workers.close();
        self.project.close();
    }
}

#[derive(Default)]
pub(crate) enum Folders {
    #[default]
    Nothing,
    Shown(Current),
    MovingOn {
        shown: Current,
        next: Current,
    },
}

pub(crate) struct Found {
    pub folder: Current,
    pub left: Option<Current>,
}

impl Folders {
    pub fn shown(&self) -> Option<&Current> {
        match self {
            Self::Nothing => None,
            Self::Shown(shown) | Self::MovingOn { shown, .. } => Some(shown),
        }
    }

    pub fn root_of(&self, opening: Opening) -> Option<PathBuf> {
        let next = if let Self::MovingOn { next, .. } = self { Some(next) } else { None };
        self.shown().into_iter().chain(next).find(|folder| folder.opening == opening).map(|folder| folder.root.clone())
    }

    pub fn opened(&mut self, next: Current) -> Option<Current> {
        let (now, left) = match take(self) {
            Self::Nothing => (Self::Shown(next), None),
            Self::Shown(shown) => (Self::MovingOn { shown, next }, None),
            Self::MovingOn { shown, next: left } => (Self::MovingOn { shown, next }, Some(left)),
        };
        *self = now;
        left
    }

    pub fn already_open(&mut self, root: &Path) -> Option<Found> {
        let (now, folder, left) = match take(self) {
            Self::Shown(shown) if shown.root == root => (Self::Shown(shown.clone()), Some(shown), None),
            Self::MovingOn { shown, next } if shown.root == root => (Self::Shown(shown.clone()), Some(shown), Some(next)),
            Self::MovingOn { shown, next } if next.root == root => (Self::MovingOn { shown, next: next.clone() }, Some(next), None),
            others => (others, None, None),
        };
        *self = now;
        folder.map(|folder| Found { folder, left })
    }

    pub fn answering(&mut self, opening: Opening) -> Option<Found> {
        let (now, folder, left) = match take(self) {
            Self::MovingOn { shown, next } if next.opening == opening => (Self::Shown(next.clone()), Some(next), Some(shown)),
            others => {
                let folder = others.shown().filter(|shown| shown.opening == opening).cloned();
                (others, folder, None)
            }
        };
        *self = now;
        folder.map(|folder| Found { folder, left })
    }

    pub fn all(self) -> Vec<Current> {
        match self {
            Self::Nothing => Vec::new(),
            Self::Shown(shown) => vec![shown],
            Self::MovingOn { shown, next } => vec![shown, next],
        }
    }
}
