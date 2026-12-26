use std::collections::BTreeMap;

use rune::{Color, Cx, El, TextStyle, Tx, icon, row, text};

use super::welcome::{THIS_BROWSER, seal};
use super::{shortcuts, switcher};
use crate::HostRequest;
use crate::kit::{Align, Entry, Size, Status, button, choice, icon_button, icons, item, menu, section, segmented, status_dot};
use crate::state::{AppState, Layout, MarginTab, Phase, View};
use crate::store::{self, plural, runs::ActiveRun};
use crate::theme::colors::share;
use crate::theme::{Accent, Look, Mode, Palette, PreferenceEvent};

const FIND_IS_NAMED_FROM: f32 = 768.0;
const KEIKAKU: &str = "Just according to keikaku. (Translator’s note: keikaku means plan.)";

pub(super) fn view(state: &AppState, cx: &Cx<AppState>, look: &'static Look) -> El {
    let look = look.on_chrome();
    let c = &look.color;
    let name = row()
        .shrink()
        .min_w(0.0)
        .items_baseline()
        .gap(8.0)
        .child(text("Sakuban").font(TextStyle { tracking: -0.325, ..look.text.ui_strong }).color(c.ink).help(KEIKAKU))
        .children(state.info.as_ref().map(|info| text(info.name.clone()).key("workspace-name").color(c.ink_3).truncate().shrink().min_w(0.0)));
    let left = [
        icon_button(look, "toggle-contents", &icons::PANEL_LEFT, "Toggle the contents column")
            .tip("Contents ( [ )")
            .shortcut("[")
            .pressed(state.contents_open)
            .on_press(store::toggle_contents)
            .el(),
        seal(26.0),
        name,
        views(state, look).ml(12.0),
    ];
    let right = row()
        .center_y()
        .gap(8.0)
        .children((state.phase == Phase::Ready && !state.connected).then(|| reconnecting(look)))
        .children(runs_in_progress(state, look))
        .children(branch(state, look))
        .children((state.capabilities.browser_files || !cx.has_native_menubar()).then(|| files(state, look)))
        .child(find(cx, look))
        .child(
            icon_button(look, "shortcuts", &icons::KEYBOARD, "Keyboard shortcuts")
                .tip("Keyboard shortcuts ( ? )")
                .shortcut("?")
                .on_press(|state, tx| store::set_shortcut_sheet_open(state, tx, true))
                .el(),
        )
        .child(
            icon_button(look, "reading-mode", &icons::BOOK_OPEN, "Reading mode")
                .tip(if state.read_only { "Reading mode is on: the document cannot be changed" } else { "Reading mode" })
                .pressed(state.read_only)
                .on_press(|state, tx| store::set_read_only(state, tx, !state.read_only))
                .el(),
        )
        .child(appearance(state, look))
        .child(
            icon_button(look, "toggle-margin", &icons::PANEL_RIGHT, "Toggle the margin column")
                .tip("Margin ( ] )")
                .shortcut("]")
                .pressed(state.margin_open && state.view == View::Document)
                .on_press(|state, tx| if state.view == View::Document { store::toggle_margin(state, tx) } else { store::open_margin(state, tx, None) })
                .el(),
        );
    row()
        .key("top-bar")
        .role("banner")
        .w_full()
        .h(44.0)
        .px(12.0)
        .gap(12.0)
        .center_y()
        .fill(c.chrome)
        .border_sides([0.0, 0.0, 1.0, 0.0], c.rule)
        .children(left)
        .child(row().grow(1.0))
        .child(right)
}

fn views(state: &AppState, look: &'static Look) -> El {
    let choices = vec![
        choice(Layout::Columns, "Columns").tip("The same sections as a tree of cards in columns"),
        choice(Layout::Page, "Document").tip("One flowing page"),
    ];
    let shown = (state.view == View::Document).then_some(&state.layout);
    segmented(look, "view", "View", choices, shown, Size::Medium, |state, layout, tx| store::set_layout(state, tx, layout))
}

fn reconnecting(look: &'static Look) -> El {
    let c = &look.color;
    row()
        .key("reconnecting")
        .role("status")
        .label("Reconnecting")
        .h(26.0)
        .px(8.0)
        .gap(5.6)
        .center_y()
        .radius(look.radius.pill)
        .border(1.0, share(c.warn, 40.0, c.rule))
        .fill(share(c.warn, 14.0, c.page))
        .help("Sakuban lost touch with this folder. Reconnecting.")
        .child(icon(&icons::WIFI_OFF, 12.0).color(c.warn).a11y_hidden())
        .child(text("Reconnecting").font(look.text.small).color(c.warn).a11y_hidden())
}

fn open_active_run(state: &mut AppState, tx: &mut Tx, run: &ActiveRun) {
    store::open_run(state, tx, Some(&run.id));
}

fn runs_in_progress(state: &AppState, look: &'static Look) -> Option<El> {
    let active = state.active_runs();
    let label = format!("{} in progress", plural(active.len(), "run"));
    let chip = button(look, "runs-in-progress", label).chip().leading(status_dot(look, Status::Running));
    match active.as_slice() {
        [] => None,
        [run] => {
            let run = run.clone();
            Some(chip.tip("Open the run in progress").on_press(move |state, tx| open_active_run(state, tx, &run)).el())
        }
        runs => {
            let chip = chip.lit(state.popup_open("runs-menu")).el();
            Some(menu(look, state, "runs-menu", chip, Align::End, active_run_items(state, runs)))
        }
    }
}

fn active_run_items(state: &AppState, runs: &[ActiveRun]) -> Vec<Entry> {
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    let entry = |run: &ActiveRun| {
        let title = state.spec.section(&run.section_ref).map_or(&run.section_title, |section| &section.title);
        let base = format!("{title} · {}", run.label);
        let times = seen.entry(base.clone()).and_modify(|times| *times += 1).or_insert(1);
        let label = if *times == 1 { base } else { format!("{base} ({times})") };
        let run = run.clone();
        item(run.id.clone(), label, move |state, tx| open_active_run(state, tx, &run)).into()
    };
    runs.iter().map(entry).collect()
}

fn branch(state: &AppState, look: &'static Look) -> Option<El> {
    let git = state.git.as_ref()?;
    let dirty = git.dirty_spec_files.len();
    let commit = || git.head.as_ref().map(|head| head.chars().take(7).collect());
    let name = git.branch.clone().or_else(commit).unwrap_or_else(|| "no commits".into());
    let tip = if dirty > 0 {
        format!("{} with uncommitted changes. Open History to make a checkpoint.", plural(dirty, "chapter"))
    } else {
        format!("On {}. The specification matches the last commit.", git.branch.as_deref().unwrap_or("a detached commit"))
    };
    let mut chip = button(look, "branch", name.clone())
        .chip()
        .leading(small_glyph(&icons::GIT_BRANCH, look.color.ink_2))
        .tip(tip.clone())
        .on_press(|state, tx| store::open_margin(state, tx, Some(MarginTab::History)));
    if dirty > 0 {
        chip = chip.trailing(text(format!("+{dirty}")).font(look.text.control_small).color(look.color.warn).a11y_hidden());
    }
    let said = if dirty > 0 { format!("{name} +{dirty}") } else { name };
    Some(chip.el().label(said).description(tip).max_w(256.0))
}

fn small_glyph(glyph: &'static rune::Icon, ink: Color) -> El {
    icon(glyph, 12.0).color(ink).a11y_hidden()
}

fn files(state: &AppState, look: &'static Look) -> El {
    let trigger = icon_button(look, "files", &icons::FOLDER_OPEN, "Files").lit(state.popup_open("files-menu")).el();
    let ask = |request: HostRequest| move |state: &mut AppState, _: &mut Tx| state.backend.host(request.clone());
    let open = |request: HostRequest| move |state: &mut AppState, tx: &mut Tx| store::open_another(state, tx, request.clone());
    let mut entries: Vec<Entry> = Vec::new();
    if state.capabilities.open_folder {
        let choose = item("open", "Open a folder…", open(HostRequest::ChooseFolder)).icon(&icons::FOLDER_OPEN);
        entries.push(if state.capabilities.browser_files { choose } else { choose.shortcut(shortcuts::OPEN_FOLDER.text()) }.into());
    }
    if state.capabilities.browser_files && !state.read_only {
        entries.push(item("import", "Import .md files…", ask(HostRequest::ImportFiles)).icon(&icons::UPLOAD).into());
    }
    if state.capabilities.browser_files {
        entries.push(item("export", "Export a copy", ask(HostRequest::ExportFiles)).icon(&icons::DOWNLOAD).into());
    }
    let here = state.host.open.as_deref();
    let others: Vec<Entry> = state
        .host
        .recent()
        .iter()
        .filter(|folder| Some(folder.path.as_str()) != here)
        .map(|folder| {
            let glyph = if folder.id == THIS_BROWSER { &icons::FILE_TEXT } else { &icons::FOLDER_OPEN };
            item(format!("recent-{}", folder.id), folder.path.clone(), open(HostRequest::OpenRecent(folder.id.clone()))).icon(glyph).into()
        })
        .collect();
    if !others.is_empty() {
        entries.extend([Entry::Rule, section("Recent")]);
        entries.extend(others);
    }
    menu(look, state, "files-menu", trigger, Align::End, entries)
}

fn find(cx: &Cx<AppState>, look: &'static Look) -> El {
    let c = &look.color;
    let glyph = small_glyph(&icons::SEARCH, c.ink_2);
    let keys = text("⌘K").font(TextStyle { size: 10.5, ..look.text.control_small }).color(c.ink_2).a11y_hidden();
    let named = cx.window_width() >= FIND_IS_NAMED_FROM;
    let chip = button(look, "find", if named { "Find" } else { "" }).chip().leading(glyph).trailing(keys);
    chip.tip("Find a chapter or section")
        .shortcut(shortcuts::shortcut_keys("find"))
        .on_press(|state, tx| switcher::set_open(state, tx, true))
        .el()
        .label("Find")
        .description("Find a chapter or section")
}

fn appearance(state: &AppState, look: &'static Look) -> El {
    let now = state.theme.preferences;
    let trigger = icon_button(look, "appearance", &icons::PALETTE, "Appearance").lit(state.popup_open("appearance-menu")).el();
    let mut entries = vec![section("Colours")];
    entries.extend(Palette::ALL.iter().map(|palette| {
        let choose = |state: &mut AppState, _: &mut Tx| state.prefer(PreferenceEvent::SetPalette(*palette));
        item(palette.id(), palette.name(), choose).radio(now.palette == *palette).stays().into()
    }));
    entries.extend([Entry::Rule, section("Mode")]);
    entries.extend(Mode::ALL.iter().map(|mode| {
        let choose = |state: &mut AppState, _: &mut Tx| state.prefer(PreferenceEvent::SetMode(*mode));
        item(mode.id(), mode.name(), choose).radio(now.mode == *mode).stays().into()
    }));
    entries.extend([Entry::Rule, section("Accent")]);
    entries.extend(Accent::ALL.iter().zip(look.accents).map(|(accent, color)| {
        let choose = |state: &mut AppState, _: &mut Tx| state.prefer(PreferenceEvent::SetAccent(*accent));
        item(accent.id(), accent.name(), choose).radio(now.accent == *accent).swatch(color).stays().into()
    }));
    menu(look, state, "appearance-menu", trigger, Align::End, entries)
}
