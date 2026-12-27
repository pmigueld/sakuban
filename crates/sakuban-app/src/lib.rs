#![deny(unsafe_code)]

pub mod args;
pub mod desk;
pub mod drafts;
pub mod files;
mod folders;
pub mod host;
pub mod leaving;
pub mod links;
pub mod login;
pub mod menu;
pub mod pace;
pub mod pictures;
pub mod preferences;
pub mod project;
pub mod recent;
pub mod running;
pub mod signals;
pub mod window;
pub mod workers;

use std::sync::{Mutex, MutexGuard, PoisonError};

pub const APP_ID: &str = "app.sakuban.desktop";

pub(crate) fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn debugging() -> bool {
    std::env::var_os("SAKUBAN_DESKTOP_DEBUG").is_some()
}
