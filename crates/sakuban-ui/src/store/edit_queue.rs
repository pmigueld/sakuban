use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use sakuban_core::{Chapter, SpecFile};

use super::files::Renames;
use super::history::HistoryEntry;
use crate::state::Then;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    Write { content: String, renames: Renames, heading: Option<usize> },
    Unchanged,
    Stale,
    Stop(String),
}

impl Change {
    pub fn write(content: String) -> Self {
        Self::Write { content, renames: Renames::new(), heading: None }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Written { heading: Option<usize> },
    Stale,
    Stopped(String),
    Refused(String),
    Missing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    Undo,
    Redo,
}

pub(crate) struct Recording {
    pub seq: u64,
    pub selected_before: Option<String>,
}

pub(crate) struct Sent {
    pub chapter: Arc<Chapter>,
    pub content: String,
    pub renames: Renames,
    pub heading: Option<usize>,
    pub overtaken: bool,
}

pub(crate) struct Job {
    pub edit: Box<dyn FnMut(&Chapter) -> Change>,
    pub recording: Option<Recording>,
    pub then: Then<Outcome>,
    pub conflicts: usize,
    pub sent: Option<Sent>,
}

#[derive(Default)]
struct Line {
    writing: Option<Job>,
    behind: VecDeque<Job>,
}

enum Ask {
    Edit { key: String, job: Job },
    Turn { turn: Turn, then: Then<bool> },
}

pub(crate) enum Start {
    Write { key: String },
    Turn { turn: Turn, then: Then<bool> },
}

#[derive(Default)]
pub struct EditQueue {
    asked: VecDeque<Ask>,
    lines: BTreeMap<String, Line>,
    turning: bool,
}

impl EditQueue {
    pub(crate) fn ask_edit(&mut self, key: String, job: Job) {
        self.asked.push_back(Ask::Edit { key, job });
    }

    pub(crate) fn ask_turn(&mut self, turn: Turn, then: Then<bool>) {
        self.asked.push_back(Ask::Turn { turn, then });
    }

    pub(crate) fn move_in_turn(&mut self, entry: &HistoryEntry, job: Job) {
        self.lines.entry(entry.key.clone()).or_default().behind.push_back(job);
    }

    pub(crate) fn next(&mut self) -> Option<Start> {
        loop {
            if let Some((key, line)) = self.lines.iter_mut().find(|(_, line)| line.writing.is_none()) {
                let key = key.clone();
                if let Some(job) = line.behind.pop_front() {
                    line.writing = Some(job);
                    return Some(Start::Write { key });
                }
                self.lines.remove(&key);
                continue;
            }
            if self.turning {
                return None;
            }
            match self.asked.pop_front()? {
                Ask::Edit { key, job } => self.lines.entry(key).or_default().behind.push_back(job),
                Ask::Turn { turn, then } if self.lines.is_empty() => {
                    self.turning = true;
                    return Some(Start::Turn { turn, then });
                }
                waits => {
                    self.asked.push_front(waits);
                    return None;
                }
            }
        }
    }

    pub(crate) fn writing(&mut self, key: &str) -> Option<&mut Job> {
        self.lines.get_mut(key)?.writing.as_mut()
    }

    pub(crate) fn finish(&mut self, key: &str) -> Option<Job> {
        self.lines.get_mut(key)?.writing.take()
    }

    pub(crate) fn finish_turn(&mut self) {
        self.turning = false;
    }

    pub fn is_idle(&self) -> bool {
        self.asked.is_empty() && self.lines.is_empty() && !self.turning
    }

    fn sent(&mut self) -> impl Iterator<Item = &mut Sent> {
        self.lines.values_mut().filter_map(|line| line.writing.as_mut()?.sent.as_mut())
    }

    pub(crate) fn renames(&mut self, file: &SpecFile) -> Renames {
        self.sent().find(|sent| sent.chapter.path == file.path && sent.content == *file.content).map(|sent| sent.renames.clone()).unwrap_or_default()
    }

    pub(crate) fn overtaken_by(&mut self, changed: &[SpecFile], removed: &[String]) {
        for sent in self.sent() {
            let path = &sent.chapter.path;
            if let Some(file) = changed.iter().rev().find(|file| file.path == *path) {
                sent.overtaken = *file.content != sent.content && file.content != sent.chapter.content;
            } else if removed.contains(path) {
                sent.overtaken = true;
            }
        }
    }
}
