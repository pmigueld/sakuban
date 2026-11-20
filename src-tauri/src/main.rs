#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod desk;
mod helper;
mod links;
mod shell_env;
mod window;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{Manager, RunEvent};

use desk::Desk;

pub fn debugging() -> bool {
    std::env::var_os("SAKUBAN_DESKTOP_DEBUG").is_some()
}

fn helper_binary() -> PathBuf {
    let name = if cfg!(windows) { "sakuban-helper.exe" } else { "sakuban-helper" };
    tauri::utils::platform::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join(name))).unwrap_or_else(|| PathBuf::from(name))
}

fn sakuban_home() -> PathBuf {
    match std::env::var_os("SAKUBAN_HOME").filter(|value| !value.is_empty()) {
        Some(home) => PathBuf::from(home),
        None => std::env::home_dir().unwrap_or_default().join(".sakuban"),
    }
}

fn folder_argument() -> Option<PathBuf> {
    std::env::args_os().skip(1).map(PathBuf::from).find(|path| path.is_dir())
}

fn main() {
    let desk = Desk::new(helper_binary(), sakuban_home());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(desk.clone())
        .manage(bridge::Streams::default())
        .invoke_handler(tauri::generate_handler![
            bridge::api_request,
            bridge::subscribe_events,
            bridge::unsubscribe_events,
            desk::desktop_state,
            desk::open_folder,
            desk::open_recent,
            links::open_external,
        ])
        .on_menu_event(|app, event| window::on_menu(app, event.id().as_ref()))
        .setup(move |app| {
            let handle = app.handle().clone();
            desk.attach(handle.clone());
            window::create(&handle)?;

            let named = folder_argument();
            let last = desk.recent().first().map(|recent| PathBuf::from(recent.path()));
            tauri::async_runtime::spawn(async move {
                let opened = match (named, last) {
                    (Some(path), _) => desk.open(&path).await,
                    (None, Some(path)) => desk.restore(&path).await,
                    (None, None) => Ok(()),
                };
                if let Err(error) = opened {
                    eprintln!("[sakuban] {error}");
                }
                desk.mark_started();
                window::refresh(&handle, false).await;
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the Sakuban desktop app could not start");

    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            if let Some(path) = urls.iter().filter_map(|url| url.to_file_path().ok()).find(|path| path.is_dir()) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = desk::open_and_show(&app, &path).await;
                });
            }
        }
        RunEvent::Exit => {
            let desk = app.state::<Arc<Desk>>().inner().clone();
            tauri::async_runtime::block_on(desk.shutdown());
        }
        _ => {}
    });
}
