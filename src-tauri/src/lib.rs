mod cloud;
mod icons;
mod keys;
mod share;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            keys::key_available,
            keys::key_seal,
            keys::key_open,
            keys::key_forget,
            cloud::cloud_send,
            share::share_apps,
            share::share_put,
            share::share_save,
            share::share_send,
            icons::app_icons
        ]);

    #[cfg(target_os = "android")]
    let builder = builder.plugin(keys::plugin()).plugin(share::plugin());

    // Desktop: in-app updates. The update address and the signing public key
    // are filled in by the build (see .github/workflows/build.yml). Without
    // them the updater has no endpoints and the update check stays silent.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .run(tauri::generate_context!())
        .expect("error while running Client Vault");
}
