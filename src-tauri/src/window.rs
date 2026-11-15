//! The one window, and the menu above it.

use std::path::Path;
use std::sync::Arc;

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

use crate::bridge::Streams;
use crate::desk::{self, Desk};
use crate::links::is_app_url;

pub const MAIN: &str = "main";
const OPEN_FOLDER: &str = "open-folder";
const CLEAR_RECENT: &str = "clear-recent";
const RECENT_PREFIX: &str = "recent:";

/// The development server's address, in a development build only.
fn dev_url(app: &AppHandle) -> Option<Url> {
    if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let dev = dev_url(app);
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Sakuban")
        .inner_size(1400.0, 900.0)
        .min_inner_size(720.0, 480.0)
        // The window stays on the packaged interface, see links.rs.
        .on_navigation(move |url| {
            let allowed = is_app_url(url, dev.as_ref());
            if !allowed {
                eprintln!("[sakuban] refused to leave the interface for {}", url.as_str().chars().take(200).collect::<String>());
            }
            allowed
        })
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
        // A page that loads again has lost whatever was listening to its event streams.
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Started {
                window.state::<Streams>().close_page(window.label());
            }
        })
        .build()
}

fn build_menu(app: &AppHandle, recent: &[desk::Recent]) -> tauri::Result<Menu<Wry>> {
    let open = MenuItemBuilder::with_id(OPEN_FOLDER, "Open Folder…").accelerator("CmdOrCtrl+O").build(app)?;
    let mut recent_menu = SubmenuBuilder::new(app, "Open Recent");
    for (index, entry) in recent.iter().enumerate() {
        recent_menu = recent_menu.text(format!("{RECENT_PREFIX}{index}"), entry.label());
    }
    if !recent.is_empty() {
        recent_menu = recent_menu.separator();
    }
    let clear = MenuItemBuilder::with_id(CLEAR_RECENT, "Clear Menu").enabled(!recent.is_empty()).build(app)?;
    let recent_menu = recent_menu.item(&clear).build()?;

    let file = SubmenuBuilder::new(app, "File").item(&open).item(&recent_menu).separator().close_window().build()?;
    // Without an Edit menu, copy and paste do nothing in a macOS window.
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let view = SubmenuBuilder::new(app, "View").fullscreen().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().build()?;

    let menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let menu = menu.item(
        &SubmenuBuilder::new(app, "Sakuban")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?,
    );
    menu.items(&[&file, &edit, &view, &window]).build()
}

/// Brings the title and the menu in line with what is open, and optionally shows it from a clean
/// page. The page keeps no state across workspaces, so loading it again is how one is replaced.
pub async fn refresh(app: &AppHandle, reload: bool) {
    let desk = app.state::<Arc<Desk>>().inner().clone();
    let workspace = desk.workspace().await;
    if let Ok(menu) = build_menu(app, &desk.offer_in_menu()) {
        let _ = app.set_menu(menu);
    }
    let Some(window) = app.get_webview_window(MAIN) else { return };
    let title = workspace.map_or_else(|| "Sakuban".to_string(), |open| format!("{} — Sakuban", open.name));
    let _ = window.set_title(&title);
    if reload {
        if let Ok(mut home) = window.url() {
            home.set_path("/");
            home.set_query(None);
            home.set_fragment(None);
            let _ = window.navigate(home);
        }
    }
}

pub fn on_menu(app: &AppHandle, id: &str) {
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        if id == OPEN_FOLDER {
            let parent = app.get_webview_window(MAIN);
            if let Some(path) = desk::choose_folder(&app, parent.as_ref()).await {
                let _ = desk::open_and_show(&app, &path).await;
            }
        } else if id == CLEAR_RECENT {
            let desk = app.state::<Arc<Desk>>().inner().clone();
            desk.clear_recent();
            // The welcome page shows the list, so it is loaded again. A page showing a workspace is
            // left alone: it does not show the list, and may hold an edit in progress.
            let on_welcome = desk.workspace().await.is_none();
            refresh(&app, on_welcome).await;
        } else if let Some(index) = id.strip_prefix(RECENT_PREFIX).and_then(|index| index.parse::<usize>().ok()) {
            // The entry the menu showed in that place, not whatever is in that place now.
            if let Some(entry) = app.state::<Arc<Desk>>().offered_in_menu(index) {
                let _ = desk::open_and_show(&app, Path::new(entry.path())).await;
            }
        }
    });
}
