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

    pub fn on(&mut self, _event: ResourceEvent<T>) -> Effects<Read> {
        todo!()
    }
}

pub fn follow_resource<T: 'static>(
    _state: &mut AppState,
    _tx: &mut Tx,
    _slot: fn(&mut AppState) -> &mut Resource<T>,
    _key: &str,
    _revision: &str,
    _request: impl FnOnce() -> Request,
    _read: fn(Reply) -> Option<T>,
) -> bool {
    todo!()
}

pub fn refresh_resource<T: 'static>(
    _state: &mut AppState,
    _tx: &mut Tx,
    _slot: fn(&mut AppState) -> &mut Resource<T>,
    _request: Request,
    _read: fn(Reply) -> Option<T>,
) {
    todo!()
}
