fn main() {
    // Naming the app's own commands puts them under the permissions in
    // capabilities/, so only the app's own page may call them.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "key_available",
            "key_seal",
            "key_open",
            "key_forget",
            "cloud_send",
            "share_apps",
            "share_put",
            "share_save",
            "share_send",
            "app_icons",
        ]),
    ))
    .expect("could not prepare the Tauri build");
}
