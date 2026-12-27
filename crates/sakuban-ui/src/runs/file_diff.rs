use super::{Diff, diff_view};
use crate::{
    state::AppState,
    store::{
        Resource, Shown,
        resource::{Read, ResourceEvent},
    },
    theme::Look,
};
use rune::{El, Tx, text};
use sakuban_core::{DiffScope, Reply, Request};
use std::collections::HashMap;

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub struct DiffOf {
    pub id: String,
    pub path: String,
    pub scope: DiffScope,
    pub against: Option<String>,
}
#[derive(Default)]
pub struct FileDiffs {
    next: u64,
    slots: HashMap<DiffOf, (u64, Resource<Diff>)>,
}
pub fn follow_file_diffs(
    state: &mut AppState,
    _tx: &mut Tx,
    slot: fn(&mut AppState) -> &mut FileDiffs,
    wanted: impl IntoIterator<Item = (DiffOf, String)>,
) -> bool {
    let wanted: HashMap<_, _> = wanted.into_iter().collect();
    let cache = slot(state);
    cache.slots.retain(|k, _| wanted.contains_key(k));
    let mut changed = false;
    for (key, revision) in wanted {
        let cache = slot(state);
        let (generation, resource) = cache.slots.entry(key.clone()).or_insert_with(|| {
            cache.next += 1;
            (cache.next, Resource::default())
        });
        let generation = *generation;
        let Some(Read(attempt)) = resource.on(ResourceEvent::Follow { key: "diff".into(), revision }).into_iter().next() else { continue };
        changed = true;
        state.call(
            Request::RunDiff { id: key.id.clone(), path: Some(key.path.clone()), scope: key.scope, against: key.against.clone() },
            move |state, _, reply| {
                let Some((current, resource)) = slot(state).slots.get_mut(&key) else { return };
                if *current != generation {
                    return;
                }
                let result = match reply {
                    Ok(Reply::Diff { diff, .. }) => Ok(Diff::parse(&diff)),
                    Err(e) => Err(e.to_string()),
                    _ => Err("The request failed".into()),
                };
                resource.on(ResourceEvent::Answered { attempt, result });
            },
        );
    }
    changed
}
pub fn run_file_diff(look: &'static Look, key: &str, diffs: &FileDiffs, of: &DiffOf) -> El {
    let note = |word: &str| text(word.to_owned()).font(look.text.small).color(look.color.ink_3);
    match diffs.slots.get(of).map(|(_, r)| r.shown("diff")).unwrap_or(Shown::Loading) {
        Shown::Loading => note("Loading the diff…"),
        Shown::Failed { error, .. } => note(error).color(look.color.bad),
        Shown::Ready(diff) | Shown::Refreshing(diff) if of.against.is_some() && diff.lines.is_empty() => note("These two runs left this file the same."),
        Shown::Ready(diff) | Shown::Refreshing(diff) => diff_view(look, key, diff, true),
    }
}
