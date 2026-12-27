#![forbid(unsafe_code)]

pub mod bundle;
pub mod check;
pub mod comments;
pub mod doctor;
pub mod host;
pub mod linux;
pub mod macos;
pub mod notices;
pub mod release;
pub mod run;
pub mod verify;
pub mod web;

pub type Done<T = ()> = Result<T, String>;
