use std::path::PathBuf;

use sakuban_core::IsolationMode;

use crate::context::Context;

pub fn docker_program(_ctx: &Context) -> Option<PathBuf> {
    todo!()
}

pub fn sbx_program(_ctx: &Context) -> Option<PathBuf> {
    todo!()
}

pub fn forget_isolation_readiness() {
    todo!()
}

pub fn isolation_problem(_ctx: &Context, _mode: IsolationMode) -> Option<String> {
    todo!()
}
