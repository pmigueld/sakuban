use rune::{MenuItem, Shortcut};
use sakuban_ui::store::open_another;
use sakuban_ui::{AppState, HostRequest, RecentFolder};

use crate::window::host;

const FILE: &str = "File";

fn with_keys(item: MenuItem<AppState>, keys: &str) -> MenuItem<AppState> {
    match keys.parse::<Shortcut>() {
        Ok(shortcut) => item.key_equivalent(shortcut),
        Err(_) => item,
    }
}

fn recent_folders(recent: &[RecentFolder]) -> Vec<MenuItem<AppState>> {
    let folder = |folder: &RecentFolder| {
        let id = folder.id.clone();
        MenuItem::with_action(format!("{}  —  {}", folder.name, folder.path), move |state: &mut AppState, tx| {
            open_another(state, tx, HostRequest::OpenRecent(id.clone()));
        })
        .id(format!("recent:{}", folder.id))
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

pub fn items(recent: &[RecentFolder]) -> Vec<MenuItem<AppState>> {
    let open = MenuItem::new("Open Folder…", |state: &mut AppState, tx| open_another(state, tx, HostRequest::ChooseFolder));
    vec![with_keys(open.id("open-folder").menu(FILE), "mod+o"), MenuItem::submenu("Open Recent", recent_folders(recent)).id("open-recent").menu(FILE)]
}
