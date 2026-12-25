use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use sakuban_core::Request;

use crate::held;

pub const MOST: usize = 8;

type Job = Box<dyn FnOnce() + Send>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lane {
    Files,
    Records,
    Free,
}

impl Lane {
    pub const fn of(request: &Request) -> Self {
        match request {
            Request::WriteFile { .. } | Request::RenameFile { .. } | Request::DeleteFile { .. } => Self::Files,
            Request::DecideIncoming { .. } | Request::DecideProposal { .. } | Request::SetVerdict { .. } => Self::Records,
            _ => Self::Free,
        }
    }
}

struct Waiting {
    lane: Lane,
    after: u64,
    job: Job,
}

#[derive(Default)]
struct Queue {
    waiting: VecDeque<Waiting>,
    files_asked: u64,
    files_done: u64,
    writing_files: bool,
    writing_records: bool,
    others: usize,
    threads: usize,
    idle: usize,
    closed: bool,
}

impl Queue {
    fn take(&mut self) -> Option<(Lane, Job)> {
        let room = self.others < MOST - 1;
        let at = self.waiting.iter().position(|waiting| match waiting.lane {
            Lane::Files => !self.writing_files,
            Lane::Records => room && !self.writing_records && self.files_done >= waiting.after,
            Lane::Free => room && self.files_done >= waiting.after,
        })?;
        let Waiting { lane, job, .. } = self.waiting.remove(at)?;
        match lane {
            Lane::Files => self.writing_files = true,
            Lane::Records => self.writing_records = true,
            Lane::Free => {}
        }
        self.others += usize::from(lane != Lane::Files);
        Some((lane, job))
    }

    fn done(&mut self, lane: Lane) {
        match lane {
            Lane::Files => (self.writing_files, self.files_done) = (false, self.files_done + 1),
            Lane::Records => self.writing_records = false,
            Lane::Free => {}
        }
        self.others -= usize::from(lane != Lane::Files);
    }

    fn still_writes(&self) -> bool {
        self.writing_files || self.writing_records || self.waiting.iter().any(|waiting| waiting.lane != Lane::Free)
    }
}

#[derive(Default)]
struct Shared {
    queue: Mutex<Queue>,
    changed: Condvar,
}

#[derive(Default)]
pub struct Workers {
    shared: Arc<Shared>,
}

fn work(shared: &Shared) {
    let mut queue = held(&shared.queue);
    loop {
        if let Some((lane, job)) = queue.take() {
            drop(queue);
            let _ = catch_unwind(AssertUnwindSafe(job));
            queue = held(&shared.queue);
            queue.done(lane);
            shared.changed.notify_all();
        } else if queue.closed && queue.waiting.is_empty() {
            queue.threads -= 1;
            return;
        } else {
            queue.idle += 1;
            queue = shared.changed.wait(queue).unwrap_or_else(PoisonError::into_inner);
            queue.idle -= 1;
        }
    }
}

impl Workers {
    pub fn send(&self, lane: Lane, job: impl FnOnce() + Send + 'static) -> bool {
        let mut queue = held(&self.shared.queue);
        if queue.closed {
            return false;
        }
        let after = queue.files_asked;
        queue.files_asked += u64::from(lane == Lane::Files);
        queue.waiting.push_back(Waiting { lane, after, job: Box::new(job) });
        if queue.idle < queue.waiting.len() && queue.threads < MOST {
            queue.threads += 1;
            let shared = Arc::clone(&self.shared);
            thread::spawn(move || work(&shared));
        }
        self.shared.changed.notify_all();
        true
    }

    pub fn finish_writing(&self, longest: Option<Duration>) -> bool {
        let queue = held(&self.shared.queue);
        match longest {
            None => {
                drop(self.shared.changed.wait_while(queue, |queue| queue.still_writes()).unwrap_or_else(PoisonError::into_inner));
                true
            }
            Some(longest) => {
                let (_, waited) = self.shared.changed.wait_timeout_while(queue, longest, |queue| queue.still_writes()).unwrap_or_else(PoisonError::into_inner);
                !waited.timed_out()
            }
        }
    }

    pub fn close(&self) {
        {
            let mut queue = held(&self.shared.queue);
            queue.closed = true;
            queue.waiting.retain(|waiting| waiting.lane != Lane::Free);
        }
        self.shared.changed.notify_all();
        self.finish_writing(None);
    }
}

impl Drop for Workers {
    fn drop(&mut self) {
        held(&self.shared.queue).closed = true;
        self.shared.changed.notify_all();
    }
}
