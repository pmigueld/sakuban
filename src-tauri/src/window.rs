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
const CLOSE_WINDOW: &str = "close-window";
const QUIT: &str = "quit";
const FULLSCREEN: &str = "fullscreen";
const MINIMIZE: &str = "minimize";
const MAXIMIZE: &str = "maximize";
#[cfg(target_os = "linux")]
const EDIT_CUT: &str = "edit-cut";
#[cfg(target_os = "linux")]
const EDIT_COPY: &str = "edit-copy";
#[cfg(target_os = "linux")]
const EDIT_PASTE: &str = "edit-paste";
#[cfg(target_os = "linux")]
const EDIT_SELECT_ALL: &str = "edit-select-all";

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
        .on_navigation(move |url| {
            let allowed = is_app_url(url, dev.as_ref());
            if !allowed {
                eprintln!("[sakuban] refused to leave the interface for {}", url.as_str().chars().take(200).collect::<String>());
            }
            allowed
        })
        .on_new_window(|_url, _features| NewWindowResponse::Deny)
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

    let file = SubmenuBuilder::new(app, "File").item(&open).item(&recent_menu).separator();
    #[cfg(target_os = "macos")]
    let file = file.close_window();
    #[cfg(not(target_os = "macos"))]
    let file = file.item(&MenuItemBuilder::with_id(CLOSE_WINDOW, "Close Window").accelerator("CmdOrCtrl+W").build(app)?);
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&MenuItemBuilder::with_id(QUIT, "Quit").accelerator("CmdOrCtrl+Q").build(app)?);
    let file = file.build()?;

    let edit = SubmenuBuilder::new(app, "Edit");
    #[cfg(target_os = "macos")]
    let edit = edit.undo().redo().separator();
    #[cfg(not(target_os = "linux"))]
    let edit = edit.cut().copy().paste().select_all();
    #[cfg(target_os = "linux")]
    let edit = edit
        .item(&MenuItemBuilder::with_id(EDIT_CUT, "Cut").build(app)?)
        .item(&MenuItemBuilder::with_id(EDIT_COPY, "Copy").build(app)?)
        .item(&MenuItemBuilder::with_id(EDIT_PASTE, "Paste").build(app)?)
        .item(&MenuItemBuilder::with_id(EDIT_SELECT_ALL, "Select All").build(app)?);
    let edit = edit.build()?;

    let view = SubmenuBuilder::new(app, "View");
    #[cfg(target_os = "macos")]
    let view = view.fullscreen();
    #[cfg(not(target_os = "macos"))]
    let view = view.item(&MenuItemBuilder::with_id(FULLSCREEN, "Full Screen").accelerator("F11").build(app)?);
    let view = view.build()?;

    let window = SubmenuBuilder::new(app, "Window");
    #[cfg(target_os = "macos")]
    let window = window.minimize().maximize();
    #[cfg(not(target_os = "macos"))]
    let window = window
        .item(&MenuItemBuilder::with_id(MINIMIZE, "Minimize").build(app)?)
        .item(&MenuItemBuilder::with_id(MAXIMIZE, "Maximize").build(app)?);
    let window = window.build()?;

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

#[cfg(target_os = "linux")]
fn edit_command(id: &str) -> Option<&'static str> {
    match id {
        EDIT_CUT => Some("Cut"),
        EDIT_COPY => Some("Copy"),
        EDIT_PASTE => Some("Paste"),
        EDIT_SELECT_ALL => Some("SelectAll"),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn run_edit(app: &AppHandle, command: &'static str) {
    use webkit2gtk::WebViewExt;
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.with_webview(move |webview| webview.inner().execute_editing_command(command));
    }
}

pub fn on_menu(app: &AppHandle, id: &str) {
    let app = app.clone();
    let id = id.to_string();
    tauri::async_runtime::spawn(async move {
        #[cfg(target_os = "linux")]
        if let Some(command) = edit_command(&id) {
            run_edit(&app, command);
            return;
        }
        if id == OPEN_FOLDER {
            let parent = app.get_webview_window(MAIN);
            if let Some(path) = desk::choose_folder(&app, parent.as_ref()).await {
                let _ = desk::open_and_show(&app, &path).await;
            }
        } else if id == CLEAR_RECENT {
            let desk = app.state::<Arc<Desk>>().inner().clone();
            desk.clear_recent();
            let on_welcome = desk.workspace().await.is_none();
            refresh(&app, on_welcome).await;
        } else if id == QUIT {
            app.exit(0);
        } else if id == CLOSE_WINDOW {
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = window.close();
            }
        } else if id == FULLSCREEN {
            if let Some(window) = app.get_webview_window(MAIN) {
                if let Ok(fullscreen) = window.is_fullscreen() {
                    let _ = window.set_fullscreen(!fullscreen);
                }
            }
        } else if id == MINIMIZE {
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = window.minimize();
            }
        } else if id == MAXIMIZE {
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() };
            }
        } else if let Some(index) = id.strip_prefix(RECENT_PREFIX).and_then(|index| index.parse::<usize>().ok()) {
            if let Some(entry) = app.state::<Arc<Desk>>().offered_in_menu(index) {
                let _ = desk::open_and_show(&app, Path::new(entry.path())).await;
            }
        }
    });
}
