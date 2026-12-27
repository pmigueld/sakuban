use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use rune::{Cx, El, Key, KeyEvent, Mods, ScrollSpec, TextStyle, Tx, col, icon, row, text};
use sakuban_core::{DiffScope, Run, RunMode, RunScope, RunVerdict, Section, SpecWorkspace, TokenCounts, short_revision};

use crate::kit::{self, Linked, Prose, Size, choice, icons};
use crate::runs::{
    DiffOf, Drift, FIGURES, FileDiffs, check_word, cost_label, follow_file_diffs, lines_changed, path_key, run_drift, run_file_diff, run_status, token_meters,
    verdict_word,
};
use crate::state::{AppState, View};
use crate::store::{self, Staleness};
use crate::theme::Look;

const COMPARE: &str = "compare";
const ANSWERS: &str = "compare-answers";
const RUN_WIDTH: f32 = 352.0;
const GAP: f32 = 16.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Mode {
    #[default]
    Each,
    Between,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Presence {
    #[default]
    Away,
    Open,
}

#[derive(Default)]
pub struct State {
    presence: Presence,
    mode: Mode,
    path: Option<String>,
    pair: [String; 2],
    diffs: FileDiffs,
    spec: Option<Arc<SpecWorkspace>>,
    drifts: HashMap<(String, String), Drift>,
    now: i64,
}

impl State {
    pub fn pair(&self) -> &[String; 2] {
        &self.pair
    }

    pub fn show_between(&mut self) {
        self.mode = Mode::Between;
    }

    pub fn pick_to(&mut self, id: &str) {
        self.pick(1, id);
    }

    fn pick(&mut self, side: usize, id: &str) {
        if self.pair[1 - side] != id {
            self.pair[side] = id.into();
        }
    }
}

fn compared(state: &AppState) -> Vec<Arc<Run>> {
    state.compare_ids.iter().filter_map(|id| state.runs.iter().find(|run| run.id == *id).cloned()).collect()
}

fn paired<'a>(runs: &'a [Arc<Run>], pair: &[String; 2]) -> Option<[&'a Arc<Run>; 2]> {
    let [from, to] = [0, 1].map(|side| runs.iter().find(|run| run.id == pair[side]));
    let from = from.or_else(|| runs.iter().find(|run| to.is_none_or(|to| to.id != run.id)))?;
    let to = to.or_else(|| runs.iter().find(|run| run.id != from.id))?;
    Some([from, to])
}

fn changed_files(runs: &[Arc<Run>]) -> Vec<(String, usize)> {
    let mut files: BTreeMap<(String, String), usize> = BTreeMap::new();
    for run in runs {
        for file in run.outcome.iter().flat_map(|outcome| &outcome.files) {
            *files.entry((file.path.to_lowercase(), file.path.clone())).or_default() += 1;
        }
    }
    files.into_iter().map(|((_, path), count)| (path, count)).collect()
}

fn chosen<'a>(files: &'a [(String, usize)], path: Option<&str>) -> Option<&'a str> {
    files.iter().find(|(file, _)| Some(file.as_str()) == path).or(files.first()).map(|(file, _)| file.as_str())
}

fn changes(run: &Run, path: &str) -> bool {
    run.outcome.as_ref().is_some_and(|outcome| outcome.files.iter().any(|file| file.path == path))
}

fn diff_of(run: &Run, path: &str, against: Option<&Run>) -> DiffOf {
    DiffOf { id: run.id.clone(), path: path.into(), scope: DiffScope::Code, against: against.map(|run| run.id.clone()) }
}

fn head(run: &Run) -> &str {
    run.outcome.as_ref().and_then(|outcome| outcome.head_commit.as_deref()).unwrap_or_default()
}

fn wanted(ui: &State, runs: &[Arc<Run>]) -> Vec<(DiffOf, String)> {
    let files = changed_files(runs);
    let Some(path) = chosen(&files, ui.path.as_deref()).filter(|_| runs.len() >= 2) else { return Vec::new() };
    match (ui.mode, paired(runs, &ui.pair)) {
        (Mode::Each, _) => runs.iter().filter(|run| changes(run, path)).map(|run| (diff_of(run, path, None), head(run).to_owned())).collect(),
        (Mode::Between, Some([from, to])) if !from.is_active() && !to.is_active() => {
            vec![(diff_of(to, path, Some(from)), format!("{}:{}", head(from), head(to)))]
        }
        _ => Vec::new(),
    }
}

fn follow_drifts(state: &mut AppState, runs: &[Arc<Run>]) {
    let spec = state.spec.clone();
    let ui = &mut state.compare_ui;
    if !ui.spec.as_ref().is_some_and(|known| Arc::ptr_eq(known, &spec)) {
        ui.drifts.clear();
    }
    for run in runs {
        ui.drifts.entry((run.id.clone(), run.revision.clone())).or_insert_with(|| run_drift(&spec, run));
    }
    ui.spec = Some(spec);
}

pub fn follow(state: &mut AppState, _now: f64, tx: &mut Tx) -> bool {
    if state.view != View::Compare {
        if state.compare_ui.presence == Presence::Open {
            state.compare_ui = State::default();
        }
        return false;
    }
    let entered = state.compare_ui.presence == Presence::Away;
    if entered {
        state.compare_ui.presence = Presence::Open;
        tx.focus_when_shown(COMPARE, false);
    }
    let runs = compared(state);
    let before = std::mem::replace(&mut state.compare_ui.now, tx.unix_ms());
    let ticked = runs.iter().any(|run| run.is_active()) && before / 1000 != state.compare_ui.now / 1000;
    if let Some(pair) = paired(&runs, &state.compare_ui.pair).map(|pair| pair.map(|run| run.id.clone())) {
        state.compare_ui.pair = pair;
    }
    follow_drifts(state, &runs);
    let wanted = wanted(&state.compare_ui, &runs);
    follow_file_diffs(state, tx, |state| &mut state.compare_ui.diffs, wanted) || entered || ticked
}

fn leave(state: &mut AppState, tx: &mut Tx) {
    store::set_view(state, tx, View::Document);
}

fn on_key(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    let leaves = event.key == Key::Escape && event.mods == Mods::NONE && !state.any_popup_open();
    if leaves {
        leave(state, tx);
    }
    leaves
}

fn note(look: &'static Look, words: impl Into<String>) -> El {
    text(words.into()).font(TextStyle { size: 12.5, line_height: 18.75, ..look.text.ui }).color(look.color.ink_3).wrap()
}

fn peak(runs: &[Arc<Run>]) -> TokenCounts {
    let most = |at: usize| runs.iter().filter_map(|run| (FIGURES[at].of)(&run.usage.counts)).max();
    TokenCounts { input_tokens: most(0), output_tokens: most(1), cache_read_tokens: most(2), cache_write_tokens: most(3), ..TokenCounts::default() }
}

fn written(state: &AppState, look: &'static Look, key: String, chapter: &str, source: &str, size: Prose) -> El {
    kit::markdown(look, key, source, size)
        .links(|target| Linked::in_spec(&state.spec, chapter, target))
        .on_link(|state, reference, tx| store::select(state, tx, Some(reference), true))
        .pictures(state.pictures())
        .selectable(true)
        .el()
}

fn specification(state: &AppState, look: &'static Look, section: Option<&Section>) -> El {
    let Some(section) = section else {
        return note(look, "The section these runs implemented is no longer in the specification.");
    };
    let title = kit::markdown_line(look, "compare-title", &section.title, look.text.headings[2]).el();
    let body = written(state, look, "compare-body".into(), &section.chapter_key, &section.body, Prose::Compact);
    let page = col().w_full().padding(12.0).gap(8.0).child(title).child(body);
    kit::card(look).shrink().min_h(128.0).child(col().key("compare-text").w_full().shrink().min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(page))
}

fn file_row(look: &'static Look, path: &str, count: usize, of: usize, active: bool) -> El {
    let c = &look.color;
    let font = TextStyle { weight: if active { 600.0 } else { 400.0 }, ..look.text.code };
    let chosen = path.to_owned();
    let row = row()
        .key(format!("compare-file-{}", path_key(path)))
        .role("button")
        .label(format!("{path} {count}/{of}"))
        .checked(active)
        .focusable(true)
        .press_on_return()
        .w_full()
        .min_w(0.0)
        .center_y()
        .gap(8.0)
        .px(6.0)
        .py(4.8)
        .radius(look.radius.control)
        .on_press(move |state: &mut AppState, _: &mut Tx| state.compare_ui.path = Some(chosen.clone()))
        .child(text(path.to_owned()).font(font).color(if active { c.ink } else { c.ink_2 }).truncate().grow(1.0).shrink().help(path))
        .child(
            text(format!("{count}/{of}"))
                .font(look.text.code_small)
                .color(if active { c.ink_2 } else { c.ink_3 })
                .help("How many of the compared runs changed this file"),
        );
    if active { row.fill(c.quiet_active) } else { row.hover_fill(c.quiet_hover) }
}

fn verdicts(look: &'static Look, run: &Run, may: bool) -> El {
    let c = &look.color;
    let line = row().w_full().center_y().gap(6.0);
    let line = if may {
        [(RunVerdict::Adopted, "adopt", "Adopted", &icons::THUMBS_UP, c.ok), (RunVerdict::Rejected, "reject", "Rejected", &icons::THUMBS_DOWN, c.bad)]
            .into_iter()
            .fold(line, |line, (verdict, key, word, glyph, ink)| {
                let (id, on) = (run.id.clone(), run.verdict == Some(verdict));
                let mark = icon(glyph, 12.0).color(if on { ink } else { c.control_ink }).a11y_hidden();
                let button = kit::button(look, format!("compare-{key}-{id}"), word).small().leading(mark).pressed(on);
                line.child(button.on_press(move |state, tx| store::set_verdict(state, tx, &id, (!on).then_some(verdict))).el())
            })
    } else {
        line.children(run.verdict.map(|verdict| verdict_word(look, verdict)))
    };
    let id = run.id.clone();
    let remove = kit::button(look, format!("compare-remove-{id}"), "Remove").small().quiet().tip("Take this run out of the comparison");
    line.child(rune::el().grow(1.0)).child(remove.on_press(move |state, tx| store::toggle_compare(state, tx, &id)).el())
}

fn facts(ui: &State, look: &'static Look, run: &Run, mixed: bool) -> El {
    let c = &look.color;
    let mut words = format!(
        "{} · {} · {}",
        if run.scope == RunScope::Chain { "Chain" } else { "Slice" },
        store::format_duration(store::run_duration_ms(run, ui.now)),
        cost_label(run)
    );
    if let Some(turns) = run.usage.turns {
        words.push_str(&format!(" · {}", store::plural(turns as usize, "turn")));
    }
    let small = |words: String| text(words).font(look.text.small).color(c.ink_3);
    row()
        .w_full()
        .flex_wrap()
        .child(small(format!("{words} · ")))
        .child(text(short_revision(&run.revision).to_owned()).font(look.text.code).color(c.ink_3).help("The revision of the specification this run was given"))
        .children(mixed.then(|| small(" · a different revision".into()).color(c.warn)))
}

fn run_card(state: &AppState, look: &'static Look, run: &Run, most: &TokenCounts, mixed: bool) -> El {
    let c = &look.color;
    let id = run.id.clone();
    let name = store::run_label(run);
    let title = text(name.clone())
        .key(format!("compare-open-{id}"))
        .role("button")
        .label(name)
        .font(TextStyle { size: 14.0, line_height: 21.0, weight: 600.0, ..look.text.ui })
        .color(c.ink)
        .truncate()
        .shrink()
        .focusable(true)
        .press_on_return()
        .help("Open this run")
        .on_press(move |state: &mut AppState, tx: &mut Tx| store::open_run(state, tx, Some(&id)));
    let measured = match &run.outcome {
        Some(outcome) => row()
            .child(lines_changed(look, look.text.code, c.ink_3, outcome.added, outcome.removed))
            .child(text(format!(" in {}", store::plural(outcome.files.len(), "file"))).font(look.text.code).color(c.ink_3)),
        None => text("Changes not measured yet").font(look.text.small).color(c.ink_3),
    };
    let drift = state.compare_ui.drifts.get(&(run.id.clone(), run.revision.clone())).filter(|drift| drift.kind != Staleness::Current);
    let may = !state.read_only && state.run_mode == RunMode::Execute;
    kit::card(look)
        .key(format!("compare-run-{}", run.id))
        .padding(12.0)
        .child(row().w_full().min_w(0.0).justify_between().gap(8.0).child(title).child(run_status(look, run)))
        .child(facts(&state.compare_ui, look, run, mixed).pt(2.0))
        .child(col().w_full().py(12.0).child(token_meters(look, &format!("compare-{}", run.id), &run.usage.counts, most)))
        .child(kit::separator(look))
        .child(
            row()
                .w_full()
                .flex_wrap()
                .center_y()
                .gap(12.0)
                .pt(8.0)
                .child(measured)
                .children(drift.map(|drift| text("spec changed since").font(look.text.small).color(c.warn).help(drift.text.clone())))
                .children(check_word(look, run)),
        )
        .child(verdicts(look, run, may).pt(8.0))
}

fn columns(count: usize, cells: impl IntoIterator<Item = El>) -> El {
    row().w_full().equal_columns(count).gap(GAP).children(cells)
}

fn heading(look: &'static Look, path: Option<&str>) -> El {
    let words = path.unwrap_or("Changes");
    kit::label(look, words).truncate().help(words)
}

fn each(state: &AppState, look: &'static Look, runs: &[Arc<Run>], path: Option<&str>) -> El {
    columns(
        runs.len(),
        runs.iter().map(|run| {
            let shown = match path {
                None => note(look, "No files to show."),
                Some(path) if !changes(run, path) => note(look, "This run did not change the file."),
                Some(path) => run_file_diff(look, &format!("compare-diff-{}", run.id), &state.compare_ui.diffs, &diff_of(run, path, None)),
            };
            col().key(format!("compare-each-{}", run.id)).min_w(0.0).gap(6.0).child(heading(look, path)).child(shown)
        }),
    )
}

fn picker(state: &AppState, look: &'static Look, side: usize, runs: &[Arc<Run>], pair: [&Arc<Run>; 2]) -> El {
    let labels: Vec<String> = runs.iter().map(|run| store::run_label(run)).collect();
    let options: Vec<(String, String)> = (runs.iter().zip(&labels).enumerate())
        .filter(|(_, (run, _))| run.id != pair[1 - side].id)
        .map(|(at, (run, label))| {
            let repeated = labels.iter().filter(|other| *other == label).count() > 1;
            (run.id.clone(), if repeated { format!("{} · {label}", at + 1) } else { label.clone() })
        })
        .collect();
    let (key, label) = [("compare-from", "From"), ("compare-to", "To")][side];
    let choice = kit::Options { key, label, options: &options, value: &pair[side].id, size: Size::Small, disabled: false };
    let select = kit::select(look, state, choice, move |state, id, _| state.compare_ui.pick(side, id));
    row().center_y().gap(8.0).child(note(look, label).color(look.color.ink_2)).child(row().w(240.0).child(select))
}

fn between(state: &AppState, look: &'static Look, runs: &[Arc<Run>], path: Option<&str>) -> El {
    let (Some(path), Some(pair)) = (path, paired(runs, &state.compare_ui.pair)) else { return note(look, "No files to show.") };
    let [from, to] = pair;
    let apart = from.base_commit.is_some() && to.base_commit.is_some() && from.base_commit != to.base_commit;
    let shown = if from.is_active() || to.is_active() {
        note(look, "Available once both runs have ended.")
    } else {
        run_file_diff(look, "compare-diff-between", &state.compare_ui.diffs, &diff_of(to, path, Some(from)))
    };
    let warning = "These runs started from different commits, so the difference includes changes made between those commits.";
    col()
        .key("compare-between")
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .child(row().flex_wrap().gap(GAP).child(picker(state, look, 0, runs, pair)).child(picker(state, look, 1, runs, pair)))
        .children(apart.then(|| note(look, warning).color(look.color.warn)))
        .child(heading(look, Some(path)))
        .child(shown)
}

fn too_few(look: &'static Look) -> El {
    let back = kit::button(look, "compare-back", "Back to the document").icon(&icons::ARROW_LEFT).on_press(leave).el();
    let words = text("Tick two or more runs in a section's Runs tab to compare them here.")
        .font(TextStyle { size: 13.5, line_height: 22.0, ..look.text.ui })
        .color(look.color.ink_2)
        .align(rune::Align::Center)
        .wrap();
    col().w_full().max_w(448.0).self_center().items_center().px(24.0).py(96.0).gap(16.0).child(words).child(back)
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx).on_page();
    let c = &look.color;
    let runs = compared(state);
    let root = col().key(COMPARE).w_full().grow(1.0).min_h(0.0).fill(c.page).focusable(true).no_focus_ring().on_key(on_key);
    if runs.len() < 2 {
        return root.child(too_few(look));
    }
    let (window_width, window_height) = cx.window_size();
    let ui = &state.compare_ui;
    let section = state.selected.as_deref().and_then(|reference| state.spec.section(reference)).or_else(|| state.spec.section(&runs[0].section_ref));
    let files = changed_files(&runs);
    let path = chosen(&files, ui.path.as_deref());
    let said = TextStyle { size: 13.0, line_height: 19.5, ..look.text.ui };
    let bar = row()
        .w_full()
        .center_y()
        .gap(12.0)
        .px(16.0)
        .py(8.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], c.rule)
        .child(kit::button(look, "compare-back", "Document").small().quiet().icon(&icons::ARROW_LEFT).on_press(leave).el())
        .child(
            row()
                .min_w(0.0)
                .shrink()
                .child(text(format!("Comparing {}{}", store::plural(runs.len(), "run"), if section.is_some() { " of " } else { "" })).font(said).color(c.ink_2))
                .children(section.map(|section| text(section.title.clone()).font(TextStyle { weight: 600.0, ..said }).color(c.ink).truncate().shrink())),
        );

    let listed = files.iter().map(|(file, count)| file_row(look, file, *count, runs.len(), Some(file.as_str()) == path));
    let list = col().key("compare-files").w_full().max_h(window_height * 0.38).scroll(ScrollSpec { stick_bottom: false }).children(listed);
    let pinned = col()
        .key("compare-pinned")
        .w((window_width * 0.22).clamp(256.0, 352.0))
        .h_full()
        .min_h(0.0)
        .pl(16.0)
        .pt(16.0)
        .pb(16.0)
        .child(kit::label(look, "The specification").pb(8.0))
        .child(specification(state, look, section))
        .child(kit::label(look, "Files changed by any run").pt(20.0).pb(4.0))
        .child(if files.is_empty() { note(look, "None of these runs changed a file.") } else { list });

    let (most, mixed) = (peak(&runs), runs.iter().any(|run| run.revision != runs[0].revision));
    let chapter = section.map_or("", |section| section.chapter_key.as_str());
    let summaries = runs.iter().map(|run| {
        let summary = run.outcome.as_ref().and_then(|outcome| outcome.summary.as_deref()).filter(|summary| !summary.is_empty());
        let body = match summary {
            Some(summary) => written(state, look, format!("compare-summary-{}", run.id), chapter, summary, Prose::Note),
            None => note(look, "No closing summary."),
        };
        col().key(format!("compare-said-{}", run.id)).min_w(0.0).gap(6.0).child(kit::label(look, "What it says it did")).child(body)
    });
    let modes = vec![choice(Mode::Each, "Each run"), choice(Mode::Between, "Between two runs")];
    let modes = kit::segmented(look, "compare-mode", "File comparison", modes, Some(&ui.mode), Size::Small, |state, mode, _| state.compare_ui.mode = mode);
    let shown = cx.layout_size(ANSWERS).map_or(0.0, |size| size[0]);
    let answers = col()
        .w(shown.max(runs.len() as f32 * (RUN_WIDTH + GAP) + GAP))
        .px(GAP)
        .pt(16.0)
        .pb(64.0)
        .child(columns(runs.len(), runs.iter().map(|run| run_card(state, look, run, &most, mixed))))
        .child(columns(runs.len(), summaries).pt(16.0))
        .child(row().pt(20.0).pb(8.0).child(modes))
        .child(if ui.mode == Mode::Each { each(state, look, &runs, path) } else { between(state, look, &runs, path) });
    let answers = col().key(ANSWERS).grow(1.0).min_w(0.0).h_full().scroll_xy().child(answers);
    root.child(bar).child(row().w_full().grow(1.0).min_h(0.0).child(pinned).child(answers))
}
