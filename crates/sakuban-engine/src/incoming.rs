use std::path::PathBuf;

use sakuban_core::{IncomingEntry, IncomingListing, ProposalDecision};

use crate::Fallible;
use crate::context::Context;

pub const WHILE_SAVING: &str = "a program that wrote while Sakuban saved";

#[derive(Clone, Copy, Debug)]
pub struct IncomingDraft<'a> {
    pub path: &'a str,
    pub base: Option<&'a str>,
    pub proposed: Option<&'a str>,
    pub who: &'a str,
    pub rescue: bool,
}

pub type CurrentText<'a> = &'a dyn Fn(&str) -> Option<String>;

pub fn incoming_folder(_ctx: &Context) -> PathBuf {
    todo!()
}

pub fn read_queue(_ctx: &Context) -> Vec<IncomingEntry> {
    todo!()
}

pub fn enqueue_incoming(_ctx: &Context, _draft: IncomingDraft<'_>) -> Fallible<IncomingEntry> {
    todo!()
}

pub fn list_incoming(_ctx: &Context, _current: CurrentText<'_>) -> Fallible<IncomingListing> {
    todo!()
}

pub fn decide_incoming(_ctx: &Context, _id: &str, _key: &str, _decision: Option<ProposalDecision>, _current: CurrentText<'_>) -> Fallible<IncomingListing> {
    todo!()
}

pub fn incoming_mark(_ctx: &Context) -> String {
    todo!()
}
