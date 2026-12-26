use crate::store::{Staleness, plural};
use sakuban_core::{Run, SpecWorkspace, compile_context, context_drift};
pub struct Drift {
    pub kind: Staleness,
    pub text: String,
}
pub fn run_drift(spec: &SpecWorkspace, run: &Run) -> Drift {
    let Some(now) = compile_context(spec, &run.section_ref, run.scope, &Default::default()) else {
        return Drift { kind: Staleness::Orphaned, text: "The section this run implemented is no longer in the specification.".into() };
    };
    if now.revision == run.revision {
        return Drift { kind: Staleness::Current, text: "The specification has not changed since this run.".into() };
    }
    let mut parts = Vec::new();
    if let Some(d) = context_drift(&run.context_parts, &now.parts) {
        if d.target {
            parts.push("the section itself".into())
        }
        if !d.context.is_empty() {
            parts.push(format!("{} of its context", plural(d.context.len(), "piece")))
        }
    }
    Drift {
        kind: Staleness::Stale,
        text: if parts.is_empty() {
            "The specification has changed since this run.".into()
        } else {
            format!("Changed since this run: {}.", parts.join(" and "))
        },
    }
}
