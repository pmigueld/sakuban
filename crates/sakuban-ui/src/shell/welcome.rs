use rune::{Align, El, Icon, ScrollSpec, TextStyle, Tx, col, icon, row, text};

use crate::HostRequest;
use crate::backend::RecentFolder;
use crate::kit::{button, icons, label};
use crate::state::AppState;
use crate::store;
use crate::theme::Look;

static SEAL: Icon = Icon {
    name: "sakuban-seal",
    view: 64.0,
    body: r##"<rect width="64" height="64" rx="13" fill="#d83c2d"/><path d="M40 12H23a10 10 0 0 0 0 20h18a10 10 0 0 1 0 20H17" fill="none" stroke="#fff4da" stroke-width="8"/><g fill="#fff4da"><rect x="31" y="4" width="28" height="17" rx="4"/><rect x="20" y="25" width="25" height="14" rx="3"/><rect x="5" y="44" width="29" height="16" rx="4"/></g><g fill="#242329"><rect x="36" y="8" width="6" height="8" rx="1.5"/><rect x="48" y="8" width="6" height="8" rx="1.5"/></g>"##,
};

const ON_THE_DESKTOP: &str = "Open a project folder. Its specification is the markdown in its spec/ folder; Sakuban offers to start one if there is none.";
const IN_A_BROWSER_WITH_FOLDERS: &str =
    "Open a project folder. Its specification is the markdown in its spec/ folder. Or start a document here, without a folder on your computer.";
const IN_A_BROWSER: &str = "Write a specification as chapters of markdown. This browser cannot open a folder on your computer; Chrome and Edge can.";
const KEPT_HERE: &str =
    "A document you start or import here is kept in this browser only. No other browser or computer has it, and clearing this site’s data deletes it.";

pub(crate) const THIS_BROWSER: &str = "browser";

pub(super) fn seal(size: f32) -> El {
    icon(&SEAL, size).a11y_hidden()
}

pub(super) fn seal_title(look: &Look, title: &str, size: f32) -> El {
    text(title)
        .role("heading")
        .level(1)
        .font(TextStyle { size, weight: 600.0, line_height: size * 1.35, ..look.text.title })
        .color(look.color.ink)
        .align(Align::Center)
        .wrap()
}

pub(super) fn note(look: &Look) -> El {
    col()
        .w(448.0)
        .max_w_full()
        .items_center()
        .px(36.0)
        .py(32.0)
        .radius(look.radius.card)
        .fill(look.color.page)
        .border(1.0, look.color.rule)
        .color(look.color.ink)
}

pub(super) fn view(state: &AppState, look: &'static Look) -> El {
    let c = &look.color;
    let can = state.capabilities;
    let open_with = |request: HostRequest| move |state: &mut AppState, tx: &mut Tx| store::open_another(state, tx, request.clone());
    let said = |body: &str, color| text(body).font(TextStyle { size: 13.5, line_height: 21.9, ..look.text.ui }).color(color).align(Align::Center).wrap();
    let intro = match (can.browser_files, can.open_folder) {
        (false, _) => ON_THE_DESKTOP,
        (true, true) => IN_A_BROWSER_WITH_FOLDERS,
        (true, false) => IN_A_BROWSER,
    };
    let open = can
        .open_folder
        .then(|| button(look, "open-folder", "Open a folder…").primary().icon(&icons::FOLDER_OPEN).on_press(open_with(HostRequest::ChooseFolder)).el());
    let start = can.browser_files.then(|| {
        let start = button(look, "start-document", "Start a document").icon(&icons::PLUS).on_press(open_with(HostRequest::OpenRecent(THIS_BROWSER.into())));
        if can.open_folder { start.el() } else { start.primary().el() }
    });
    let import = can
        .browser_files
        .then(|| button(look, "import-files", "Import .md files…").icon(&icons::UPLOAD).on_press(|state, _| state.backend.host(HostRequest::ImportFiles)).el());
    let actions = row().flex_wrap().justify_center().gap(8.0).pt(20.0).children(open).children(start).children(import);
    let kept = can.browser_files.then(|| said(KEPT_HERE, c.ink_3).font(TextStyle { size: 12.0, line_height: 18.0, ..look.text.ui }).pt(12.0));
    let problem = state.host.problem.as_deref().map(|problem| said(problem, c.bad).key("problem").role("alert").pt(16.0));
    let recent = (!state.host.recent().is_empty()).then(|| {
        col()
            .key("recent")
            .role("group")
            .label("Recent")
            .w_full()
            .pt(32.0)
            .child(label(look, "Recent").px(6.0).pb(4.0))
            .children(state.host.recent().iter().enumerate().map(|(at, folder)| recent_folder(look, at, folder)))
    });
    let sheet = note(look)
        .key("welcome")
        .role("main")
        .child(seal(56.0))
        .child(seal_title(look, "Sakuban", 24.0).pt(20.0))
        .child(said(intro, c.ink_2).pt(8.0))
        .child(actions)
        .children(kept)
        .children(problem)
        .children(recent);
    col()
        .key("welcome-page")
        .w_full()
        .h_full()
        .fill(c.desk)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().min_h_frac(1.0).center().px(24.0).py(40.0).child(sheet))
}

fn recent_folder(look: &'static Look, at: usize, folder: &RecentFolder) -> El {
    let c = &look.color;
    let id = folder.id.clone();
    let place = (folder.path != folder.name)
        .then(|| text(folder.path.clone()).font(look.text.small).color(c.ink_3).truncate_head().align(Align::End).grow(1.0).min_w(0.0).a11y_hidden());
    row()
        .key(format!("recent-{at}"))
        .role("button")
        .label(folder.name.clone())
        .description(folder.path.clone())
        .focusable(true)
        .w_full()
        .center_y()
        .gap(12.0)
        .px(8.0)
        .py(7.2)
        .radius(look.radius.control)
        .hover_fill(c.quiet_hover)
        .help(folder.path.clone())
        .on_press(move |state: &mut AppState, tx: &mut Tx| store::open_another(state, tx, HostRequest::OpenRecent(id.clone())))
        .child(text(folder.name.clone()).font(TextStyle { weight: 500.0, ..look.text.ui }).color(c.ink).a11y_hidden())
        .children(place)
}
