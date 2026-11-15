fn main() {
    // Every command the page may call is named here, which makes each one need a grant in
    // capabilities/main.json. A command that is not granted is refused.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "api_request",
        "subscribe_events",
        "unsubscribe_events",
        "desktop_state",
        "open_folder",
        "open_recent",
        "open_external",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("failed to run the Tauri build script");
}
