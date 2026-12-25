use rune::{MenuItem, Shortcut};
use sakuban_ui::shell::{Held, Press, shortcut};
use sakuban_ui::store::open_another;
use sakuban_ui::{AppState, HostRequest, RecentFolder};

use crate::window::host;

const FILE: &str = "File";
const GO: &str = "Go";
const SECTION: &str = "Section";
const VIEW: &str = "View";
const HELP: &str = "Help";

pub const ACTIONS: [(&str, &str, &str); 16] = [
    (GO, "find", "Find…"),
    (GO, "previous", "Section Above"),
    (GO, "next", "Section Below"),
    (GO, "parent", "Parent Section"),
    (GO, "child", "First Subsection"),
    (SECTION, "edit", "Edit"),
    (SECTION, "add-above", "Add Section Above"),
    (SECTION, "add-below", "Add Section Below"),
    (SECTION, "add-subsection", "Add Subsection"),
    (SECTION, "move-up", "Move Up"),
    (SECTION, "move-down", "Move Down"),
    (SECTION, "run", "Run…"),
    (VIEW, "contents", "Show or Hide Contents"),
    (VIEW, "margin", "Show or Hide Margin"),
    (VIEW, "highlight", "Highlight Context"),
    (HELP, "shortcuts", "Keyboard Shortcuts"),
];

fn action(menu: &str, id: &'static str, label: &str, open: bool) -> Option<MenuItem<AppState>> {
    let shortcut = shortcut(id)?;
    let item = MenuItem::with_action(label, move |state: &mut AppState, tx| {
        shortcut.run(state, tx);
    });
    let item = item.id(id).menu(menu).enabled(open);
    let keys = shortcut.combos.iter().filter(|combo| shortcut.everywhere && combo.held == Held::Command && !combo.shift && !combo.alt);
    let keys = keys
        .flat_map(|combo| combo.presses)
        .find_map(|press| if let Press::Char(char) = press { format!("mod+{char}").parse::<Shortcut>().ok() } else { None });
    Some(match keys {
        Some(keys) => item.key_equivalent(keys).keys_first(),
        None => item,
    })
}

fn recent_folders(recent: &[RecentFolder]) -> Vec<MenuItem<AppState>> {
    let folder = |folder: &RecentFolder| {
        let id = folder.id.clone();
        let open = move |state: &mut AppState, tx: &mut _| open_another(state, tx, HostRequest::OpenRecent(id.clone()));
        MenuItem::with_action(format!("{}  —  {}", folder.name, folder.path), open).id(format!("recent:{}", folder.id))
    };
    let clear = MenuItem::new("Clear Menu", |_: &mut AppState, _| {
        if let Some(host) = host() {
            host.desk.clear_recent();
        }
    });
    let mut items = recent.iter().map(folder).collect::<Vec<_>>();
    if !items.is_empty() {
        items.push(MenuItem::separator().id("recent-end"));
    }
    items.push(clear.id("clear-recent").enabled(!recent.is_empty()));
    items
}

pub fn items(open: bool, recent: &[RecentFolder]) -> Vec<MenuItem<AppState>> {
    let choose = MenuItem::new("Open Folder…", |state: &mut AppState, tx| open_another(state, tx, HostRequest::ChooseFolder));
    let choose = choose.id("open-folder").menu(FILE);
    let choose = match "mod+o".parse::<Shortcut>() {
        Ok(keys) => choose.key_equivalent(keys),
        Err(_) => choose,
    };
    let files = [choose, MenuItem::submenu("Open Recent", recent_folders(recent)).id("open-recent").menu(FILE)];
    files.into_iter().chain(ACTIONS.iter().filter_map(|(menu, id, label)| action(menu, id, label, open))).collect()
}
