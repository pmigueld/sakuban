use crate::types::*;
use crate::workspace::SpecWorkspace;

#[derive(Clone, Debug, Default)]
pub struct CompileOptions {
    pub spec_dir: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextDrift {
    pub target: bool,
    pub context: Vec<String>,
}

pub fn compile_context(_ws: &SpecWorkspace, _target_ref: &str, _scope: RunScope, _options: &CompileOptions) -> Option<CompiledContext> {
    todo!()
}

pub fn short_revision(revision: &str) -> &str {
    revision.get(..8).unwrap_or(revision)
}

pub fn context_drift(_before: &[ContextPart], _now: &[ContextPart]) -> Option<ContextDrift> {
    todo!()
}
