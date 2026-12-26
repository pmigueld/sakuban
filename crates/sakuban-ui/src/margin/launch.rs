use super::*;
use crate::state::AgentDiscovery;
use rune::TextEdit;
use sakuban_core::{AgentInfo, RunTarget, RunsBlocker};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use store::preferences::{RUN_TARGETS, keep};

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Picks {
    picked: Vec<String>,
    efforts: BTreeMap<String, String>,
    custom: BTreeMap<String, Vec<String>>,
}
#[derive(Default)]
struct Fields {
    filter: TextEdit,
    typed: TextEdit,
}
#[derive(Default)]
pub(super) struct Launcher {
    fields: BTreeMap<String, Fields>,
    picks: Option<Picks>,
    phase: Launch,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Launch {
    #[default]
    Idle,
    Starting,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaunchEvent {
    Start,
    Finished,
}
impl Launch {
    #[must_use]
    pub const fn on(self, event: LaunchEvent) -> Self {
        match event {
            LaunchEvent::Start => Self::Starting,
            LaunchEvent::Finished => Self::Idle,
        }
    }
}
pub(super) fn follow(s: &mut AppState) -> bool {
    let u = &mut s.margin_ui.launcher;
    let first = u.picks.is_none();
    u.picks.get_or_insert_with(|| s.backend.preference(RUN_TARGETS).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default());
    if let AgentDiscovery::Ready(agents) = &s.agents {
        for a in agents {
            u.fields.entry(a.id.clone()).or_default();
        }
    }
    first
}
fn update(s: &mut AppState, t: &mut Tx, f: impl FnOnce(&mut Picks)) {
    let p = s.margin_ui.launcher.picks.get_or_insert_default();
    f(p);
    if let Ok(json) = serde_json::to_string(p) {
        keep(s, t, RUN_TARGETS, json)
    }
}
fn add(s: &mut AppState, t: &mut Tx, id: &str) {
    let typed = &mut s.margin_ui.launcher.fields.entry(id.into()).or_default().typed;
    let model = typed.text.trim().to_owned();
    if model.is_empty() {
        return;
    }
    *typed = Default::default();
    update(s, t, |p| {
        let models = p.custom.entry(id.into()).or_default();
        if !models.contains(&model) {
            models.push(model.clone())
        }
        let key = format!("{id}\n{model}");
        if !p.picked.contains(&key) {
            p.picked.push(key)
        }
    })
}
fn agent(l: L, s: &AppState, a: &AgentInfo, i: usize, p: &Picks) -> El {
    let mut head = pair().flex_wrap().child(text(&a.label).font(l.text.ui_strong));
    if a.available
        && let Some(v) = &a.version
    {
        head = head.child(code(l, v))
    }
    head = head.child(note(l, store::isolation_word(a.isolation)).help(store::isolation_explained(a.isolation)));
    if a.available && !a.efforts.is_empty() {
        let id = a.id.clone();
        let options: Vec<_> = std::iter::once("default".to_owned()).chain(a.efforts.iter().cloned()).map(|v| (v.clone(), v)).collect();
        head = head.child(col().grow(1.)).child(note(l, "Effort")).child(kit::select(
            l,
            s,
            kit::Options {
                key: &format!("margin-effort-{i}"),
                label: &format!("{} effort", a.label),
                options: &options,
                value: p.efforts.get(&id).filter(|e| !e.is_empty()).map_or("default", String::as_str),
                size: Size::Small,
                disabled: false,
            },
            move |s, v, t| {
                update(s, t, |p| {
                    p.efforts.insert(id.clone(), if v == "default" { String::new() } else { v.into() });
                })
            },
        ));
    }
    let mut body = col().w_full().gap(6.).child(head);
    if let Some(b) = &a.billing_note {
        body = body.child(note(l, b).color(l.color.warn))
    }
    if !a.available {
        return body.child(note(l, a.reason.as_deref().unwrap_or("not installed")));
    }
    let Some(fields) = s.margin_ui.launcher.fields.get(&a.id) else { return body };
    let mut models: Vec<_> = a.models.iter().map(|m| (&m.id, &m.label)).collect();
    if let Some(custom) = p.custom.get(&a.id) {
        for m in custom {
            if !models.iter().any(|(id, _)| *id == m) {
                models.push((m, m))
            }
        }
    }
    let many = models.len() > 8;
    if many {
        let id = a.id.clone();
        body = body.child(
            kit::text_field(l, format!("margin-filter-{i}"), format!("Filter {} models", a.label), &fields.filter, move |s| {
                &mut s.margin_ui.launcher.fields.entry(id.clone()).or_default().filter
            })
            .small()
            .placeholder(format!("Filter {} models", models.len()))
            .el(),
        )
    }
    let q = fields.filter.text.trim().to_lowercase();
    let mut chips = pair().flex_wrap();
    let mut shown = 0;
    for (j, (model, label)) in models.into_iter().enumerate() {
        let key = format!("{}\n{model}", a.id);
        let picked = p.picked.contains(&key);
        if many && !picked && (q.is_empty() || !model.to_lowercase().contains(&q)) {
            continue;
        }
        chips = chips.child(
            kit::toggle_chip(l, format!("margin-model-{i}-{j}"), label, picked)
                .tip(model)
                .on_press(move |s, t| update(s, t, |p| if picked { p.picked.retain(|k| k != &key) } else { p.picked.push(key.clone()) }))
                .el(),
        );
        shown += 1;
        if shown == 24 {
            break;
        }
    }
    if shown == 0 && many {
        chips = chips.child(note(l, "Type to find a model."))
    }
    let id = a.id.clone();
    let submit_id = id.clone();
    let submit = move |s: &mut AppState, t: &mut Tx| add(s, t, &submit_id);
    body.child(chips).child(
        pair()
            .child(
                kit::text_field(l, format!("margin-typed-{i}"), format!("Another {} model id", a.label), &fields.typed, move |s| {
                    &mut s.margin_ui.launcher.fields.entry(id.clone()).or_default().typed
                })
                .mono()
                .small()
                .placeholder("Another model id")
                .on_submit(submit.clone())
                .el()
                .grow(1.)
                .shrink(),
            )
            .child(kit::button(l, format!("margin-add-{i}"), "Add").small().disabled(fields.typed.text.trim().is_empty()).on_press(submit).el()),
    )
}
const NONE: &str = "No agent is installed on this machine. Sakuban drives command-line agents such as Claude Code or opencode.";
pub(super) fn body(l: L, s: &AppState, x: &Section) -> El {
    let mut header = pair().child(scope(l, s)).child(col().grow(1.));
    if let Some(c) = s.context_of(&x.reference, s.scope) {
        header = header.child(
            code(l, format!("≈{} tokens of context", store::format_tokens(Some(c.tokens_estimate as u64))))
                .help(format!("{} characters of context will be sent", c.chars)),
        )
    }
    let n = s.spec.descendants(x).len();
    let beneath = store::plural(n, "section");
    let hint = match (s.scope, n) {
        (RunScope::Slice, 0) => "This section only.".into(),
        (RunScope::Slice, _) => format!("This section only. The {beneath} beneath it are separate slices."),
        (RunScope::Chain, 0) => "This section has nothing beneath it, so a chain is the same as a slice.".into(),
        _ => format!("This section and the {beneath} beneath it, as one piece of work."),
    };
    let mut out = kit::card(l).padding(12.).gap(10.).child(header).child(note(l, hint));
    let available = &s.runs_available;
    if !available.available {
        let mut why =
            col().w_full().gap(8.).child(words(l, "margin-unavailable", available.reason.as_deref().unwrap_or("Runs are not available in this workspace.")));
        if available.blocker == Some(RunsBlocker::NoCommits) && s.capabilities.git && s.git.as_ref().is_some_and(|g| !g.dirty_spec_files.is_empty()) {
            why = why.child(
                kit::button(l, "margin-first", "Open History to make a checkpoint")
                    .small()
                    .on_press(|s, t| store::set_margin_tab(s, t, MarginTab::History))
                    .el(),
            )
        }
        return out.child(boxed(l, why));
    }
    let retry = || kit::button(l, "margin-retry", "Try again").small().on_press(store::load_runs_and_agents).el();
    let agents = match &s.agents {
        AgentDiscovery::Loading => return out.child(note(l, "Looking for agents…")),
        AgentDiscovery::Empty => return out.child(kit::value(l, NONE).color(l.color.ink_2)).child(row().child(retry())),
        AgentDiscovery::Failed(reason) => {
            let why =
                col().w_full().gap(8.).child(kit::value(l, "Could not check which agents are installed.")).child(note(l, reason)).child(row().child(retry()));
            return out.child(boxed(l, why));
        }
        AgentDiscovery::Ready(a) => a,
    };
    let Some(p) = &s.margin_ui.launcher.picks else { return out };
    for (i, a) in agents.iter().enumerate() {
        out = out.child(agent(l, s, a, i, p))
    }
    if !agents.iter().any(|a| a.available) {
        out = out.child(note(l, NONE))
    }
    let targets: Vec<_> = p
        .picked
        .iter()
        .filter_map(|k| {
            let (id, m) = k.split_once('\n')?;
            agents.iter().any(|a| a.id == id && a.available).then(|| RunTarget {
                agent_id: id.into(),
                model: Some(m.into()),
                effort: p.efforts.get(id).filter(|v| !v.is_empty()).cloned(),
            })
        })
        .collect();
    let busy = s.margin_ui.launcher.phase == Launch::Starting;
    let name = if busy {
        "Starting…".into()
    } else if targets.is_empty() {
        "Choose a model to run".into()
    } else {
        format!("Run on {}", store::plural(targets.len(), "model"))
    };
    let id = x.reference.clone();
    out.child(
        kit::button(l, "margin-start", name)
            .primary()
            .icon(&kit::icons::PLAY)
            .fill_width()
            .disabled(busy || targets.is_empty())
            .on_press(move |s, t| {
                let phase = s.margin_ui.launcher.phase;
                if phase == Launch::Idle {
                    s.margin_ui.launcher.phase = phase.on(LaunchEvent::Start);
                    store::start_runs(s, t, &id, s.scope, targets.clone(), |s, _, _| {
                        s.margin_ui.launcher.phase = s.margin_ui.launcher.phase.on(LaunchEvent::Finished);
                    });
                }
            })
            .el(),
    )
}
