use rune::Tx;
use rune::machine::{Attempt, Effects, Seq};
use sakuban_core::{Reply, Request};

use crate::state::AppState;

#[derive(Clone, Debug, PartialEq)]
enum Phase {
    Unasked,
    Loading(Attempt),
    Refreshing(Attempt),
    Ready,
    Failed(String),
}

#[derive(Clone, Debug)]
pub struct Resource<T> {
    key: String,
    revision: String,
    data: Option<T>,
    phase: Phase,
    seq: Seq,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shown<'a, T> {
    Loading,
    Ready(&'a T),
    Refreshing(&'a T),
    Failed { data: Option<&'a T>, error: &'a str },
}

#[derive(Clone, Debug, PartialEq)]
pub enum ResourceEvent<T> {
    Follow { key: String, revision: String },
    Refresh,
    Answered { attempt: Attempt, result: Result<T, String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Read(pub Attempt);

impl<T> Default for Resource<T> {
    fn default() -> Self {
        Self { key: String::new(), revision: String::new(), data: None, phase: Phase::Unasked, seq: Seq::default() }
    }
}

impl<T> Resource<T> {
    pub fn key(&self) -> &str {
        &self.key
    }

    pub fn shown(&self, key: &str) -> Shown<'_, T> {
        if self.key != key {
            return Shown::Loading;
        }
        match (&self.phase, &self.data) {
            (Phase::Ready, Some(data)) => Shown::Ready(data),
            (Phase::Refreshing(_), Some(data)) => Shown::Refreshing(data),
            (Phase::Failed(error), data) => Shown::Failed { data: data.as_ref(), error },
            _ => Shown::Loading,
        }
    }

    pub fn on(&mut self, event: ResourceEvent<T>) -> Effects<Read> {
        match event {
            ResourceEvent::Follow { key, revision } => {
                if self.phase == Phase::Unasked || self.key != key {
                    *self = Self { key, revision, data: None, phase: Phase::Unasked, seq: self.seq };
                    self.read()
                } else if self.revision != revision {
                    self.revision = revision;
                    self.read()
                } else {
                    Effects::none()
                }
            }
            ResourceEvent::Refresh if self.phase == Phase::Unasked => Effects::none(),
            ResourceEvent::Refresh => self.read(),
            ResourceEvent::Answered { attempt, result } => {
                if matches!(self.phase, Phase::Loading(asked) | Phase::Refreshing(asked) if asked == attempt) {
                    self.phase = match result {
                        Ok(data) => {
                            self.data = Some(data);
                            Phase::Ready
                        }
                        Err(reason) if reason.is_empty() => Phase::Failed(FAILED.into()),
                        Err(reason) => Phase::Failed(reason),
                    };
                }
                Effects::none()
            }
        }
    }

    fn read(&mut self) -> Effects<Read> {
        let attempt = self.seq.next();
        self.phase = if self.data.is_some() { Phase::Refreshing(attempt) } else { Phase::Loading(attempt) };
        Effects::one(Read(attempt))
    }
}

const FAILED: &str = "The request failed";

pub fn follow_resource<T: 'static>(
    state: &mut AppState,
    _tx: &mut Tx,
    slot: fn(&mut AppState) -> &mut Resource<T>,
    key: &str,
    revision: &str,
    request: impl FnOnce() -> Request,
    read: fn(Reply) -> Option<T>,
) -> bool {
    let resource = slot(state);
    if resource.phase != Phase::Unasked && resource.key == key && resource.revision == revision {
        return false;
    }
    let effects = resource.on(ResourceEvent::Follow { key: key.into(), revision: revision.into() });
    ask(state, slot, effects, request, read)
}

pub fn refresh_resource<T: 'static>(
    state: &mut AppState,
    _tx: &mut Tx,
    slot: fn(&mut AppState) -> &mut Resource<T>,
    request: Request,
    read: fn(Reply) -> Option<T>,
) {
    let effects = slot(state).on(ResourceEvent::Refresh);
    ask(state, slot, effects, || request, read);
}

fn ask<T: 'static>(
    state: &mut AppState,
    slot: fn(&mut AppState) -> &mut Resource<T>,
    effects: Effects<Read>,
    request: impl FnOnce() -> Request,
    read: fn(Reply) -> Option<T>,
) -> bool {
    let Some(Read(attempt)) = effects.into_iter().next() else { return false };
    state.call(request(), move |state, _, result| {
        let result = match result {
            Ok(reply) => read(reply).ok_or_else(|| FAILED.into()),
            Err(error) => Err(error.to_string()),
        };
        slot(state).on(ResourceEvent::Answered { attempt, result });
    });
    true
}
